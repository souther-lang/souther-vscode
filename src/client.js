// A language client that owns its server's process and never starts a server again. The process is
// spawned here, so `abandon()` ends it at once; whether a server that went away is started again is
// its owner's to decide, and the client only says that it went away. After `abandon()` nothing of
// the client reaches the user.
//
// The server keeps nothing it would have to write out before it ends, so it is ended outright, with
// every process it started: a java given as a wrapper runs the JVM as its child. On POSIX the server
// leads a process group of its own and the group is killed; on Windows the tree under the server is
// killed while the server runs. A process it started that outlives it on Windows, out of the tree's
// reach, holds a pipe whose other end is closed: souther-lsp ends when its input does.
//
// This reads what the library does inside — the promise of a start under way, the order a close is
// handled in, the reader's timer — so package.json names one version of it, the one
// test/client.test.mjs runs against.

'use strict';

const { execFile, spawn } = require('child_process');
const path = require('path');
const {
  CloseAction, ErrorAction, LanguageClient, State, StreamMessageReader, StreamMessageWriter,
} = require('vscode-languageclient/node');

/**
 * A client for the server `run` launches (`command`, `args`, `options`), with the library's
 * `clientOptions`, that writes to `channel` whatever happens to the process. It owns the
 * disposables in `owns` and disposes them once abandoned. `wentAway()` is called when a server that
 * ran has gone, and never for one abandoned or one whose start failed: the start says that. `start`
 * spawns a process as `child_process.spawn` does.
 */
function ownedClient(run, clientOptions, channel, { owns = [], wentAway = () => {}, start = spawn } = {}) {
  const own = { abandoned: false, ran: false, process: undefined, closed: undefined, done: false, killing: false };

  // The library calls this in the same turn as `start()`, so there is a process to end from then on.
  const server = async () => {
    // On POSIX the server leads a process group of its own, so ending the group ends what it started.
    const child = start(run.command, run.args, { ...run.options, detached: process.platform !== 'win32' });
    child.on('error', (error) => {
      channel.appendLine(`the language server's process failed: ${error.message}`);
    });
    child.on('exit', (code, signal) => {
      if (!own.abandoned) {
        channel.appendLine(`the language server's process ended ${signal ? `on ${signal}` : `with code ${code}`}`);
      }
    });
    child.stderr.on('data', (data) => {
      if (!own.abandoned) {
        channel.append(data.toString());
      }
    });
    own.process = child;
    // Closed once its stdio is: every process holding it has ended, or it could not be started at
    // all. A process it started may hold its stdio after it exited.
    own.closed = new Promise((resolve) => child.once('close', () => {
      own.done = true;
      resolve();
    }));
    const reader = new StreamMessageReader(child.stdout);
    // The reader times a message it has read only part of and sets its timer again each time it
    // fires, disposed or not, so a server that ended mid-message would leave one behind for good.
    // Nothing listens for what the timer says.
    reader.partialMessageTimeout = 0;
    return {
      reader,
      writer: quietWriter(new StreamMessageWriter(child.stdin), () => own.abandoned),
    };
  };

  /** Ends the server's process and every process it started. */
  const end = () => {
    const child = own.process;
    if (!child || child.pid === undefined || own.done) {
      return;
    }
    if (process.platform === 'win32') {
      // Not once it has exited, when its id may name another process; what it started ends when its
      // input does.
      if (own.killing || child.exitCode !== null || child.signalCode !== null) return;
      own.killing = true;
      // By its full path: a bare command is looked up in the working directory first on Windows.
      const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
      execFile(taskkill, ['/pid', String(child.pid), '/t', '/f'], (error) => {
        // The server has exited already, or taskkill could not run: Node kills no process that
        // has exited.
        if (error) child.kill();
      });
      return;
    }
    try {
      // Its group, whether or not it has exited itself: a process it started still holds its
      // stdio, and the group's id is not given to another while a member lives. One that left the
      // group and alone holds the stdio ends when its input does.
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // The group is gone already.
    }
  };

  class Client extends LanguageClient {
    // What the library says goes to the output, never to a notification: the launch says what the
    // user is to hear. Once abandoned, nothing it says is of a server still there.
    error(message, data) {
      if (!own.abandoned) super.error(message, data, false);
    }

    // The library answers a start whose connection closed during the handshake with nothing, and
    // leaves the start's own promise rejected with no one waiting on it. This answers with that
    // promise, so the caller hears the start failed.
    //
    // A start that failed ends its server, however it failed: one that refused the handshake is
    // otherwise left running with its connection open.
    start() {
      const answered = super.start();
      const started = this._onStart;
      started?.catch(() => end());
      return answered.then(() => started);
    }

    // The library stops a client whose handshake failed without waiting on the answer, which is a
    // refusal while it still starts. The answer is the caller's as ever; one nobody waits on is
    // let be.
    stop(timeout) {
      const stopping = super.stop(timeout);
      stopping.catch(() => {});
      return stopping;
    }

    /**
     * Answers once the server's process, if one was started, has closed, and only then: the owner
     * lets another server start on that answer. It never fails.
     */
    abandon() {
      own.abandoned = true;
      end();
      letGo();
      return own.closed ?? Promise.resolve();
    }
  }

  // What it owns is its from the call on: a client that cannot be made lets go of it too.
  let client;
  try {
    client = makeClient(Client);
  } catch (error) {
    letGo();
    throw error;
  }
  client.onDidChangeState(({ newState }) => {
    if (newState === State.Running) own.ran = true;
  });
  return client;

  function letGo() {
    for (const disposable of owns.splice(0)) {
      try {
        disposable.dispose();
      } catch (error) {
        channel.appendLine(`disposing what the language client held failed: ${error.message}`);
      }
    }
  }

  function makeClient(Client) {
    return new Client('souther', 'Souther Language Server', server, {
      ...clientOptions,
      // A message is handled a turn after it is read; one read before the client was abandoned is
      // dropped when its turn comes, so nothing an abandoned server sent reaches the user.
      connectionOptions: {
        ...clientOptions.connectionOptions,
        messageStrategy: {
          handleMessage: (message, next) => {
            if (!own.abandoned) next(message);
          },
        },
      },
      // A failed handshake fails the start, which the launch says.
      initializationFailedHandler: () => false,
      errorHandler: {
        // A connection that errs — a write to a server that has gone, or a server that answers
        // nonsense — is of no more use, and its server is ended; the close that follows is a
        // server that went away like any other.
        error: () => {
          end();
          return { action: ErrorAction.Continue, handled: true };
        },
        // A server whose connection closed is of no more use either. It is said to have gone once
        // its process has closed and the library has written of the close, so both are in the
        // output.
        closed: () => {
          end();
          if (own.ran) {
            own.closed.then(() => setImmediate(() => {
              if (!own.abandoned) wentAway();
            }));
          }
          return { action: CloseAction.DoNotRestart, message: 'The connection to the language server closed.', handled: true };
        },
      },
    });
  }
}

/**
 * `writer`, whose writes never fail and which writes nothing once `abandoned()`. The library rejects
 * a request whose write failed twice over, once where nobody waits; `writer` tells the connection of
 * the failure through `onError` in any case, and a request left unanswered is rejected where the
 * library waits, when the connection closes.
 */
function quietWriter(writer, abandoned) {
  return {
    onError: (listener) => writer.onError(listener),
    onClose: (listener) => writer.onClose(listener),
    end: () => writer.end(),
    dispose: () => writer.dispose(),
    write: (message) => (abandoned() ? Promise.resolve() : writer.write(message).catch(() => {})),
  };
}

module.exports = { ownedClient, quietWriter };
