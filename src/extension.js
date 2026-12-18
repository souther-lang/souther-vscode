// The VS Code client for the Souther language server. It settles which java to run, downloading a
// runtime when the machine has none new enough, then launches the bundled jar over stdio; all
// language features come from the server.

'use strict';

const fs = require('fs');
const path = require('path');
const { ProgressLocation, commands, window, workspace } = require('vscode');

const { initializationOptions } = require('./adequacy');
const { ownedClient } = require('./client');
const { probeJava, resolveJava, runCommand } = require('./java');
const { Launches, Refusal } = require('./launches');
const { settingCommand, settingFile, usableFolder } = require('./paths');
const { launchOf, toolingOf } = require('./tooling');
const { downloadJre, javaExecutable, managedJava, platformSelectors } = require('./download');
const { Status } = require('./status');

let status;
let launches;
/** The first workspace folder the running launch read its settings against. */
let readAgainst;

async function activate(context) {
  status = new Status();
  launches = new Launches({
    prepare: (live) => prepare(context, live),
    say: {
      starting: (reason) => status.starting(reason),
      failed: fail,
      ready: (detail) => status.ready(detail),
    },
  });
  context.subscriptions.push(
    status,
    commands.registerCommand('souther.showOutput', () => status.show()),
    commands.registerCommand('souther.restartServer', () => start()),
    // What the server is launched with — the jar, the java, the measurement level in the handshake —
    // is read once, when it starts, and a relative jar or java against the first workspace folder.
    // A running server cannot be told about any of them, so a change to one starts it again.
    workspace.onDidChangeConfiguration((change) => {
      if (change.affectsConfiguration('souther.adequacy') || change.affectsConfiguration('souther.server')) {
        start();
      }
    }),
    workspace.onDidChangeWorkspaceFolders(() => {
      if (firstFolder() !== readAgainst) {
        start();
      }
    }),
  );
  await start();
}

/** Starts the server in place of the one running, if any. */
function start() {
  status.starting();
  return launches.start();
}

/**
 * What to launch, settled for a launch that is `live` while it is the current one; see Launches.
 * Nothing here makes a client, and nothing is written once the launch is not live.
 */
async function prepare(context, live) {
  readAgainst = firstFolder();
  const log = (line) => {
    if (live()) {
      status.log(line);
    }
  };
  const jar = serverJar(context);
  if (!fs.existsSync(jar)) {
    throw new Refusal(`the language server jar is missing (${jar})`);
  }

  let tooling;
  try {
    tooling = toolingOf(jar);
  } catch (error) {
    // A jar of an older Souther may state nothing, and the way back is the bundled one.
    const configured = workspace.getConfiguration('souther').get('server.jar');
    throw new Refusal(configured
      ? `${error.message}. It is the jar souther.server.jar names; leave that setting empty to run the bundled server`
      : error.message);
  }

  const where = runIn(context);
  const java = await settleJava(context, tooling.minimum, where, live, log);
  if (!java) {
    return undefined;
  }

  const run = launchOf(java.path, tooling, jar, where);
  return {
    client: ({ wentAway }) => {
      const watcher = workspace.createFileSystemWatcher('**/*.sou');
      return ownedClient(run, {
        documentSelector: [{ scheme: 'file', language: 'souther' }],
        synchronize: { fileEvents: watcher },
        initializationOptions: initializationOptions(
          workspace.getConfiguration('souther').get('adequacy')),
        outputChannel: status.channel,
      }, status.channel, { owns: [watcher], wentAway });
    },
    ready: `Java ${java.major} at ${java.path}`,
  };
}

/**
 * The absolute path of the jar to run: the user's `souther.server.jar` when set, a relative one read
 * against the folder `firstFolder` gives, otherwise the bundled one. Everything after this reads this
 * path, so the jar whose metadata decides the launch is the jar launched.
 */
function serverJar(context) {
  let configured;
  try {
    configured = settingFile('souther.server.jar',
      workspace.getConfiguration('souther').get('server.jar'), firstFolder());
  } catch (error) {
    throw new Refusal(error.message);
  }
  return configured ?? context.asAbsolutePath(path.join('server', 'souther-lsp.jar'));
}

/** The workspace folder a relative path in a setting is read against, if one is usable. */
function firstFolder() {
  return usableFolder(workspace.workspaceFolders);
}

/**
 * The directory the java probe and the server both run in: the extension's own storage, never the
 * workspace. Every path a setting names is made absolute before it runs, so this decides only where
 * the OS looks up a bare command such as `java`, and on Windows it looks in this directory before
 * the PATH: a java.exe a workspace holds is never run for one. Run in one directory with one
 * environment, a `java` looked up is the same file for the probe and the launch. The server reads
 * no path against it.
 */
function runIn(context) {
  const storage = context.globalStorageUri.fsPath;
  fs.mkdirSync(storage, { recursive: true });
  return storage;
}

/**
 * The java to launch with. An explicit `souther.server.java` that cannot run the server is refused
 * rather than passed over — silently running some other runtime would hide the misconfiguration.
 * When nothing on the machine fits, the user is offered a download. Undefined when the launch
 * stopped being `live` while the user was asked or the download ran. `log` writes to the output.
 */
async function settleJava(context, minimum, where, live, log) {
  const storage = context.globalStorageUri.fsPath;
  fs.mkdirSync(storage, { recursive: true });
  const os = platformSelectors(process.platform, process.arch)?.os;

  // A path is made one that names the same file wherever it is read (./paths), and the probe runs
  // in `where`, the directory the server is launched in. JAVA_HOME is read where the environment
  // set it, this process's own directory.
  let configured;
  try {
    configured = settingCommand('souther.server.java',
      workspace.getConfiguration('souther').get('server.java'), firstFolder());
  } catch (error) {
    throw new Refusal(error.message);
  }
  const probe = (java) => probeJava(java, (command, args) => runCommand(command, args, where));
  const resolution = await resolveJava({
    minimum,
    configured,
    managed: managedJava(storage, minimum, process.platform),
    javaHome: process.env.JAVA_HOME
      ? javaExecutable(path.resolve(process.env.JAVA_HOME), os)
      : undefined,
  }, probe);

  switch (resolution.kind) {
    case 'ok':
      log(`Using the Java ${resolution.major} at ${resolution.path} (${resolution.origin})`);
      return resolution;
    case 'configured-unusable':
      throw new Refusal(`souther.server.java points at ${resolution.path}, which does not run`);
    case 'configured-too-old':
      throw new Refusal(`souther.server.java points at Java ${resolution.major}; the server needs ${minimum}`);
    default:
      for (const candidate of resolution.tried) {
        log(candidate.major === null
          ? `No java at ${candidate.path} (${candidate.origin})`
          : `Java ${candidate.major} at ${candidate.path} (${candidate.origin}) is too old`);
      }
      return offerDownload(storage, minimum, probe, live, log);
  }
}

/**
 * For each Java major, the offer to download one that is open: the question and then the download,
 * answering with the java downloaded, or undefined when the user declined. There is one per major
 * at a time, since a download works in a place of the major's own.
 */
const offers = new Map();

/**
 * Offers to download a Java `minimum`, and hands it on only once `probe` says it is one. A launch
 * that comes while an offer for the same major is open — its question or its download — is not
 * asked again and takes that offer's answer. An answer or a download that ends after the launch
 * stopped being `live` hands nothing on and says nothing.
 */
async function offerDownload(storage, minimum, probe, live, log) {
  // Superseded while it looked for a java: the question is not its to ask.
  if (!live()) {
    return undefined;
  }
  let javaPath;
  let major;
  try {
    javaPath = await offerOnce(storage, minimum);
    major = javaPath === undefined ? undefined : await probe(javaPath);
  } catch (error) {
    if (!live()) {
      return undefined;
    }
    explainManualSetup(minimum, log);
    throw new Refusal(`the Java download failed: ${error.message}`);
  }
  if (!live()) {
    return undefined;
  }
  if (javaPath === undefined) {
    explainManualSetup(minimum, log);
    throw new Refusal(`no Java ${minimum} was found`);
  }
  if (major === null || major < minimum) {
    explainManualSetup(minimum, log);
    throw new Refusal(`the downloaded java at ${javaPath} ${major === null ? 'does not run' : `is Java ${major}`}; the server needs ${minimum}`);
  }
  log(`Downloaded a Java ${major} to ${javaPath}`);
  return { path: javaPath, major, origin: 'downloaded' };
}

/** The open offer for a Java `major`, or a new one. */
function offerOnce(storage, major) {
  if (!offers.has(major)) {
    offers.set(major, (async () => {
      const answer = await window.showInformationMessage(
        `Souther needs Java ${major} to run its language server. Download one now?`,
        'Download', 'Not now');
      if (answer !== 'Download') {
        return undefined;
      }
      return window.withProgress(
        { location: ProgressLocation.Notification, title: `Souther: downloading Java ${major}` },
        (progress) => downloadJre({
          major,
          storageDir: storage,
          nodePlatform: process.platform,
          nodeArch: process.arch,
          report: (message) => progress.report({ message }),
        }));
    })().finally(() => offers.delete(major)));
  }
  return offers.get(major);
}

function explainManualSetup(minimum, log) {
  log('');
  log(`Install a Java ${minimum} runtime yourself and the extension will find it:`);
  log(`  https://adoptium.net/temurin/releases/?version=${minimum}`);
  log('Put it on the PATH or in JAVA_HOME, or point souther.server.java at its java');
  log('executable. Then run "Souther: Restart Language Server".');
}

function fail(reason) {
  status.failed(reason);
  window.showErrorMessage(`Souther: ${reason}`, 'Show output').then((answer) => {
    if (answer) {
      status.show();
    }
  });
}

/** Stops the server; answers once it has stopped. */
function deactivate() {
  return launches?.stop();
}

module.exports = { activate, deactivate };
