// Holds src/client.js to what it adds to the library's client, against the real library and real
// server processes: an abandoned client ends its server and everything it started at once and
// passes nothing on; a start that failed, however it failed, ends its server and is answered as
// failed; a server that ran and went away is said to have gone and is never started again.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import Module, { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
// A case that takes its context is a `test`: on the Node the oldest VS Code runs, `it` hands its
// function a callback instead.
import { after, describe, it, test } from 'node:test';
import { fileURLToPath } from 'node:url';

/** Whatever the library asks of the editor, answered with something inert. */
function inert(name) {
  return new Proxy(function thing() { return inert(`${name}()`); }, {
    get: (target, key) => {
      if (key === 'then') return undefined;
      if (key === Symbol.iterator) return function* nothing() {};
      if (key === Symbol.toPrimitive) return () => name;
      if (key === 'dispose') return () => {};
      if (key === 'prototype') return target.prototype;
      return inert(`${name}.${String(key)}`);
    },
    construct: () => inert(`new ${name}`),
  });
}

class EventEmitter {
  constructor() {
    this.listeners = [];
    this.event = (listener) => {
      this.listeners.push(listener);
      return { dispose: () => { this.listeners = this.listeners.filter((other) => other !== listener); } };
    };
  }

  fire(value) { for (const listener of [...this.listeners]) listener(value); }

  dispose() { this.listeners = []; }
}

class Disposable {
  constructor(release) { this.release = release; }

  dispose() { this.release?.(); }

  static from(...disposables) { return new Disposable(() => disposables.forEach((one) => one?.dispose?.())); }
}

/** The notifications the library put up, which are none: what the user hears is the launch's. */
const notified = [];
const notify = (message) => { notified.push(message); return Promise.resolve(undefined); };

const vscode = new Proxy({
  version: '1.90.0',
  window: new Proxy({ showErrorMessage: notify, showWarningMessage: notify, showInformationMessage: notify },
    { get: (target, key) => target[key] ?? inert(`window.${String(key)}`) }),
  EventEmitter,
  Disposable,
  workspace: new Proxy({ workspaceFolders: undefined, textDocuments: [] },
    { get: (target, key) => (key in target ? target[key] : inert(`workspace.${String(key)}`)) }),
}, { get: (target, key) => target[key] ?? inert(`vscode.${String(key)}`) });

const load = Module._load;
Module._load = function loadVscode(request, ...rest) {
  return request === 'vscode' ? vscode : load.call(this, request, ...rest);
};
const require = createRequire(import.meta.url);
const { ownedClient, quietWriter } = require('../src/client.js');

/**
 * A language server over stdio, run by `node -e`, in `mode`:
 * `answers` says `up` on stderr, answers initialize, and then keeps writing to stderr and logging;
 * `crashes` answers initialize and exits once the client says it runs; `refuses` answers initialize with an error and stays;
 * `garbles` answers initialize and then sends a message with no length; `hangsUp` answers it,
 * closes its output once the client says it runs, and stays; `garblesEarly` sends
 * that in place of an answer; `exits` exits at once; `silent` never answers; `stubborn` says
 * `stubborn` and its pid on stderr, never answers, and outlives SIGTERM and the end of its input;
 * `wrapper` runs a `stubborn` one as its child on its own stdin and stdout, as a wrapper script runs
 * a JVM, passes on what that says on stderr, and exits; `wrapperStays` runs one on its own stdio
 * and stays.
 */
function server(mode) {
  const send = (message, then) => {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
    process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
    process.stdout.write(body, then);
  };
  if (mode === 'exits') {
    process.exit(0);
  }
  if (mode === 'wrapper') {
    const child = require('child_process').spawn(process.execPath, ['-e', `(${server})('stubborn')`],
      { stdio: ['inherit', 'inherit', 'pipe'] });
    child.stderr.once('data', (data) => process.stderr.write(data, () => process.exit(0)));
    return;
  }
  if (mode === 'wrapperStays') {
    require('child_process').spawn(process.execPath, ['-e', `(${server})('stubborn')`], { stdio: 'inherit' });
    setInterval(() => {}, 1000);
    return;
  }
  if (mode === 'stubborn') {
    process.on('SIGTERM', () => {});
    setInterval(() => {}, 1000);
    process.stderr.write(`stubborn ${process.pid}\n`);
  }
  if (mode === 'refuses') {
    setInterval(() => {}, 1000);
  }
  if (mode === 'answers') {
    process.stderr.write('up\n');
  }
  let pending = Buffer.alloc(0);
  process.stdin.on('data', (data) => {
    pending = Buffer.concat([pending, data]);
    for (;;) {
      const end = pending.indexOf('\r\n\r\n');
      if (end < 0) return;
      const length = Number(/Content-Length: (\d+)/i.exec(pending.subarray(0, end).toString())[1]);
      if (pending.length < end + 4 + length) return;
      const message = JSON.parse(pending.subarray(end + 4, end + 4 + length).toString());
      pending = pending.subarray(end + 4 + length);
      // The client runs by the time it says `initialized`.
      if (message.method === 'initialized' && mode === 'crashes') process.exit(1);
      if (message.method === 'initialized' && mode === 'hangsUp') {
        setInterval(() => {}, 1000);
        require('fs').closeSync(1);
      }
      if (message.method !== 'initialize' || mode === 'silent' || mode === 'stubborn') continue;
      if (mode === 'refuses') {
        send({ id: message.id, error: { code: -32603, message: 'refused' } });
        continue;
      }
      if (mode === 'garblesEarly') {
        process.stdout.write('Content-Type: nonsense\r\n\r\n');
        continue;
      }
      send({ id: message.id, result: { capabilities: {} } }, () => {
        if (mode === 'garbles') process.stdout.write('Content-Type: nonsense\r\n\r\n');
        if (mode === 'answers') {
          setInterval(() => {
            process.stderr.write('tick\n'.repeat(1000));
            send({ method: 'window/logMessage', params: { type: 3, message: 'logged' } });
          }, 0);
        }
      });
    }
  });
}

/** Every server process the tests started, and every one those started, ended once they are done. */
const started = { processes: [], pids: [] };
after(() => {
  // Not by the group alone: that is what the tests hold the client to.
  for (const child of started.processes) {
    child.kill('SIGKILL');
  }
  for (const pid of started.pids) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Ended already.
    }
  }
});

/**
 * A client whose server runs in `mode`; the server processes it started; what it wrote to its
 * output; and, each time it said its server went away, what its output held then.
 */
function clientOf(mode, { command = process.execPath, owns } = {}) {
  const said = [];
  const channel = { appendLine: (line) => said.push(line), append: (text) => said.push(text), show() {}, dispose() {}, clear() {} };
  const spawned = [];
  const wentAway = [];
  const client = ownedClient(
    { command, args: [], options: {} },
    { documentSelector: [], outputChannel: channel },
    channel,
    {
      owns,
      wentAway: () => wentAway.push(said.join('\n')),
      start: (file, args, options) => {
        spawned.push(spawn(file, ['-e', `(${server})(${JSON.stringify(mode)})`], options));
        started.processes.push(spawned.at(-1));
        return spawned.at(-1);
      },
    });
  return { client, spawned, said, wentAway };
}

/** Lets what is due in this turn, and the library's handling of a close, happen. */
const turn = () => new Promise((resolve) => setImmediate(resolve));

const ended = (child) => child.exitCode !== null || child.signalCode !== null;

/** Whether a process `pid` names is there, ended and not yet reaped included. */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Answers once `holds()`, failing instead once the test `t` has run out of time. */
async function until(t, holds) {
  while (!holds()) {
    if (t.signal.aborted) throw new Error('gave up waiting');
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe('ownedClient', { timeout: 5000, concurrency: true }, () => {
  it('ends the server of a client abandoned while it starts, which fails the start, says nothing and lets go of what it owns', async () => {
    const watcher = { disposed: false, dispose() { this.disposed = true; } };
    const { client, spawned, said } = clientOf('silent', { owns: [watcher] });
    const failed = assert.rejects(client.start());
    await client.abandon();
    const endedWhenAnswered = ended(spawned[0]);
    await failed;
    assert.deepEqual([spawned.length, endedWhenAnswered, watcher.disposed, said], [1, true, true, []]);
  });

  it('lets go of what it was handed when it cannot be made', () => {
    const watcher = { disposed: false, dispose() { this.disposed = true; } };
    const unreadable = { get documentSelector() { throw new Error('unreadable'); } };
    assert.throws(() => ownedClient({ command: process.execPath, args: [] }, unreadable, { appendLine() {} }, { owns: [watcher] }), /unreadable/);
    assert.equal(watcher.disposed, true);
  });

  it('lets go of all it owns though one fails to be let go of, and answers', async () => {
    const watcher = { disposed: false, dispose() { this.disposed = true; } };
    const { client, said } = clientOf('silent', { owns: [{ dispose() { throw new Error('busy'); } }, watcher] });
    await client.abandon();
    assert.deepEqual([watcher.disposed, said], [true, ['disposing what the language client held failed: busy']]);
  });

  test('ends every process a running server started', async (t) => {
    const { client, said } = clientOf('wrapperStays');
    const failed = assert.rejects(client.start());
    let stubborn;
    await until(t, () => (stubborn = said.join('').match(/stubborn (\d+)/)));
    started.pids.push(Number(stubborn[1]));
    await client.abandon();
    await failed;
    // Ended by then, though perhaps not yet reaped.
    await until(t, () => !alive(Number(stubborn[1])));
  });

  // On Windows a process the server started that outlives it is out of reach, and ends when its
  // input does; this one does not.
  test('ends every process a server started, though one outlives SIGTERM and the server itself has exited', { skip: process.platform === 'win32' }, async (t) => {
    const { client, said } = clientOf('wrapper');
    const failed = assert.rejects(client.start());
    let stubborn;
    await until(t, () => (stubborn = said.join('').match(/stubborn (\d+)/)));
    started.pids.push(Number(stubborn[1]));
    // The connection closes with the wrapper's input, and the start fails.
    await failed;
    await client.abandon();
    await until(t, () => !alive(Number(stubborn[1])));
  });

  it('says why a server could not be started, and is abandoned at once', async () => {
    const { client, said } = clientOf('silent', { command: join(dirname(fileURLToPath(import.meta.url)), 'missing') });
    await assert.rejects(client.start());
    await client.abandon();
    assert.match(said.join(''), /process failed: spawn .*ENOENT/);
  });

  test('passes on what a server says until it is abandoned, which ends it without saying it went away', async (t) => {
    const { client, spawned, said, wentAway } = clientOf('answers');
    await client.start();
    await until(t, () => /^up$/m.test(said.join('')) && /logged/.test(said.join('')));
    // What the server wrote before it was abandoned and is read after.
    spawned[0].stderr.pause();
    await until(t, () => spawned[0].stderr.readableLength > 0);
    said.length = 0;
    const abandoned = client.abandon();
    spawned[0].stderr.resume();
    await abandoned;
    await turn();
    assert.deepEqual([said, wentAway], [[], []]);
  });

  test('says a server that ran went away once how it ended is in the output, and does not start it again', async (t) => {
    const { client, spawned, wentAway } = clientOf('crashes');
    await client.start();
    await until(t, () => wentAway.length > 0);
    await turn();
    assert.deepEqual([spawned.length, wentAway.length], [1, 1]);
    assert.match(wentAway[0], /process ended with code 1/);
    assert.match(wentAway[0], /The connection to the language server closed\./);
  });

  test('ends a server whose connection errs, which then went away', async (t) => {
    const { client, spawned, wentAway } = clientOf('garbles');
    await client.start();
    await until(t, () => wentAway.length > 0 && ended(spawned[0]));
  });

  // A process on Windows that closes its own output leaves the pipe open.
  test('ends a server whose connection closed while it runs, and says it went away once it has ended', { skip: process.platform === 'win32' }, async (t) => {
    const { client, wentAway } = clientOf('hangsUp');
    await client.start();
    await until(t, () => wentAway.length > 0);
    assert.match(wentAway[0], /process ended/);
  });

  test('ends a server whose connection errs while it starts, and fails the start without saying it went away', async (t) => {
    const { client, spawned, wentAway } = clientOf('garblesEarly');
    await assert.rejects(client.start());
    await until(t, () => ended(spawned[0]));
    await turn();
    await turn();
    assert.deepEqual(wentAway, []);
  });

  test('ends a server that refused the handshake, and fails the start without saying it went away', async (t) => {
    const { client, spawned, wentAway } = clientOf('refuses');
    await assert.rejects(client.start());
    await until(t, () => ended(spawned[0]));
    await turn();
    await turn();
    assert.deepEqual(wentAway, []);
  });

  test('fails the start of a server that went away while it started, puts up nothing, and does not say it went away', async (t) => {
    const { client, spawned, wentAway } = clientOf('exits');
    await assert.rejects(client.start());
    await until(t, () => ended(spawned[0]));
    await turn();
    await turn();
    assert.deepEqual([wentAway, notified], [[], []]);
  });

  it('writes nothing once abandoned, and answers a write that failed as done', async () => {
    const wrote = [];
    const writer = (abandoned) => quietWriter({ write: async (message) => { wrote.push(message); throw new Error('EPIPE'); } }, () => abandoned);
    await writer(false).write('live');
    await writer(true).write('abandoned');
    assert.deepEqual(wrote, ['live']);
  });
});
