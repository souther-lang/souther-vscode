// The VS Code client for the Souther language server. It settles which java to run, downloading a
// runtime when the machine has none new enough, then launches the bundled jar over stdio; all
// language features come from the server.

'use strict';

const fs = require('fs');
const path = require('path');
const { ProgressLocation, commands, window, workspace } = require('vscode');
const { LanguageClient, TransportKind } = require('vscode-languageclient/node');

const { initializationOptions } = require('./adequacy');
const { probeJava, resolveJava, runCommand } = require('./java');
const { settingCommand, settingFile, usableFolder } = require('./paths');
const { launchOf, toolingOf } = require('./tooling');
const { downloadJre, javaExecutable, managedJava, platformSelectors } = require('./download');
const { Status } = require('./status');

let client;
let status;

async function activate(context) {
  status = new Status();
  context.subscriptions.push(
    status,
    commands.registerCommand('souther.showOutput', () => status.show()),
    commands.registerCommand('souther.restartServer', () => restart(context)),
    // The measurement level is part of the handshake, so a running server cannot be told about a
    // new one. Restarting is what makes the setting take effect.
    workspace.onDidChangeConfiguration((change) => {
      if (change.affectsConfiguration('souther.adequacy')) {
        restart(context);
      }
    }),
  );
  await start(context);
}

async function start(context) {
  status.starting();

  let jar;
  try {
    jar = serverJar(context);
  } catch (error) {
    fail(error.message);
    return;
  }
  if (!fs.existsSync(jar)) {
    fail(`the language server jar is missing (${jar})`);
    return;
  }

  let tooling;
  try {
    tooling = toolingOf(jar);
  } catch (error) {
    // A jar of an older Souther may state nothing, and the way back is the bundled one.
    const configured = workspace.getConfiguration('souther').get('server.jar');
    fail(configured
      ? `${error.message}. It is the jar souther.server.jar names; leave that setting empty to run the bundled server`
      : error.message);
    return;
  }

  const where = runIn(context);
  const java = await settleJava(context, tooling.minimum, where);
  if (!java) {
    return;
  }

  const run = { ...launchOf(java.path, tooling, jar, where), transport: TransportKind.stdio };
  client = new LanguageClient('souther', 'Souther Language Server', { run, debug: run }, {
    documentSelector: [{ scheme: 'file', language: 'souther' }],
    synchronize: { fileEvents: workspace.createFileSystemWatcher('**/*.sou') },
    initializationOptions: initializationOptions(
      workspace.getConfiguration('souther').get('adequacy')),
    outputChannel: status.channel,
  });

  try {
    await client.start();
    status.ready(`Java ${java.major} at ${java.path}`);
  } catch (error) {
    client = undefined;
    fail(`the language server did not start: ${error.message}`);
  }
}

/**
 * The absolute path of the jar to run: the user's `souther.server.jar` when set, a relative one read
 * against the folder `firstFolder` gives, otherwise the bundled one. Everything after this reads this
 * path, so the jar whose metadata decides the launch is the jar launched.
 */
function serverJar(context) {
  const configured = settingFile('souther.server.jar',
    workspace.getConfiguration('souther').get('server.jar'), firstFolder());
  return configured ?? context.asAbsolutePath(path.join('server', 'souther-lsp.jar'));
}

/** The workspace folder a relative path in a setting is read against, if one is usable. */
function firstFolder() {
  return usableFolder(workspace.workspaceFolders);
}

/**
 * The directory the java probe and the server both run in: the usable workspace folder, or without
 * one the extension's own storage. Run in one directory with one environment, a `java` the OS
 * looks up is the same file for the probe and the launch.
 */
function runIn(context) {
  const storage = context.globalStorageUri.fsPath;
  fs.mkdirSync(storage, { recursive: true });
  return firstFolder() ?? storage;
}

/**
 * The java to launch with. An explicit `souther.server.java` that cannot run the server is reported
 * rather than passed over — silently running some other runtime would hide the misconfiguration.
 * When nothing on the machine fits, the user is offered a download.
 */
async function settleJava(context, minimum, where) {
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
    fail(error.message);
    return null;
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
      status.log(`Using the Java ${resolution.major} at ${resolution.path} (${resolution.origin})`);
      return resolution;
    case 'configured-unusable':
      fail(`souther.server.java points at ${resolution.path}, which does not run`);
      return null;
    case 'configured-too-old':
      fail(`souther.server.java points at Java ${resolution.major}; the server needs ${minimum}`);
      return null;
    default:
      for (const candidate of resolution.tried) {
        status.log(candidate.major === null
          ? `No java at ${candidate.path} (${candidate.origin})`
          : `Java ${candidate.major} at ${candidate.path} (${candidate.origin}) is too old`);
      }
      return offerDownload(storage, minimum, probe);
  }
}

/** Offers to download a Java `minimum`, and hands it on only once `probe` says it is one. */
async function offerDownload(storage, minimum, probe) {
  const answer = await window.showInformationMessage(
    `Souther needs Java ${minimum} to run its language server. Download one now?`,
    'Download', 'Not now');
  if (answer !== 'Download') {
    fail(`no Java ${minimum} was found`);
    explainManualSetup(minimum);
    return null;
  }

  return window.withProgress(
    { location: ProgressLocation.Notification, title: `Souther: downloading Java ${minimum}` },
    async (progress) => {
      try {
        const javaPath = await downloadJre({
          major: minimum,
          storageDir: storage,
          nodePlatform: process.platform,
          nodeArch: process.arch,
          report: (message) => progress.report({ message }),
        });
        const major = await probe(javaPath);
        if (major === null || major < minimum) {
          fail(`the downloaded java at ${javaPath} ${major === null ? 'does not run' : `is Java ${major}`}; the server needs ${minimum}`);
          explainManualSetup(minimum);
          return null;
        }
        status.log(`Downloaded a Java ${major} to ${javaPath}`);
        return { path: javaPath, major, origin: 'downloaded' };
      } catch (error) {
        fail(`the Java download failed: ${error.message}`);
        explainManualSetup(minimum);
        return null;
      }
    });
}

function explainManualSetup(minimum) {
  status.log('');
  status.log(`Install a Java ${minimum} runtime yourself and the extension will find it:`);
  status.log(`  https://adoptium.net/temurin/releases/?version=${minimum}`);
  status.log('Put it on the PATH or in JAVA_HOME, or point souther.server.java at its java');
  status.log('executable. Then run "Souther: Restart Language Server".');
}

function fail(reason) {
  status.failed(reason);
  window.showErrorMessage(`Souther: ${reason}`, 'Show output').then((answer) => {
    if (answer) {
      status.show();
    }
  });
}

async function restart(context) {
  if (client) {
    await client.stop();
    client = undefined;
  }
  await start(context);
}

async function deactivate() {
  if (client) {
    await client.stop();
    client = undefined;
  }
}

module.exports = { activate, deactivate };
