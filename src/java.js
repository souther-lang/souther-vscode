// Deciding which `java` runs the language server. This module deliberately does not import the
// vscode API: it takes the candidate paths and a way to run a command, and returns a decision, so
// the resolution order is testable without an editor.

'use strict';

const { execFile } = require('child_process');

/**
 * The major version out of `java -XshowSettings:properties -version`. Reading the property is
 * steadier than parsing the `java version "..."` banner, whose shape has changed across releases.
 * Returns null when the output has no such property.
 */
function parseSpecificationVersion(output) {
  const match = /^\s*java\.specification\.version\s*=\s*(\S+)/m.exec(output ?? '');
  if (!match) {
    return null;
  }
  // Old runtimes report 1.8 rather than 8; everything from 9 on reports the major alone.
  const parts = match[1].split('.');
  const major = Number(parts[0] === '1' ? parts[1] : parts[0]);
  return Number.isInteger(major) ? major : null;
}

/**
 * Runs a command in the directory `cwd` and hands back stdout and stderr joined, whatever the exit
 * status. A command that cannot be started at all fails too, whether node says so by an error or by
 * throwing, as it does for a Windows `.cmd` it will not run without a shell.
 */
function runCommand(command, args, cwd, exec = execFile) {
  return new Promise((resolve) => {
    try {
      exec(command, args, { timeout: 10_000, cwd }, (error, stdout, stderr) => {
        resolve({ failed: Boolean(error), output: `${stdout ?? ''}${stderr ?? ''}` });
      });
    } catch (error) {
      resolve({ failed: true, output: error.message });
    }
  });
}

const SETTINGS = ['-XshowSettings:properties', '-version'];

/**
 * What the runtime at `javaPath` is, started with `jvmArgs`, the flags the server is launched with:
 * `{ major }`, its major version, null when it cannot be run or read; and `refuses`, what it said,
 * when it runs but not with those flags. Whether a JVM takes a flag depends on its build as well as
 * its version, so it is asked with them. `run` runs it; the extension's runs it in the directory the
 * server is launched in, so a bare `java` is the same file for the probe and the launch.
 */
async function probeJava(javaPath, jvmArgs, run = runCommand) {
  if (!javaPath) {
    return { major: null };
  }
  // `-version` exits 0 on every supported runtime that takes the flags.
  const asked = await run(javaPath, [...jvmArgs, ...SETTINGS]);
  if (!asked.failed) {
    return { major: parseSpecificationVersion(asked.output) };
  }
  if (jvmArgs.length === 0) {
    return { major: null };
  }
  const bare = await run(javaPath, SETTINGS);
  const major = bare.failed ? null : parseSpecificationVersion(bare.output);
  return major === null ? { major } : { major, refuses: whatItSaid(asked.output) };
}

/**
 * The first line a JVM that would not start wrote of why. A JVM first says which options it picked
 * up from the environment (JAVA_TOOL_OPTIONS, JDK_JAVA_OPTIONS, _JAVA_OPTIONS), whatever happens.
 */
function whatItSaid(output) {
  return output.split(/\r?\n/).map((line) => line.trim())
    .find((line) => line !== '' && !line.startsWith('Picked up ')) ?? 'it did not say why';
}

/**
 * Picks the runtime to launch the server with.
 *
 * `configured` is the user's `souther.server.java`. It is never silently passed over: when it is set
 * but does not fit, the answer says why rather than falling through to another runtime, because
 * quietly running a different java than the one that was asked for is worse than stopping.
 *
 * The rest are tried in order — a runtime this extension downloaded earlier, JAVA_HOME, then the
 * PATH — and the first one that fits wins.
 *
 * `minimum` is the oldest Java feature release the server runs on, as the jar states it. `probe`
 * answers as `probeJava` does, asking with the flags the jar states. A runtime fits when it runs, is
 * `minimum` or newer, and takes those flags.
 */
async function resolveJava(sources, probe) {
  const { minimum, configured, managed, javaHome, pathJava = 'java' } = sources;
  // Compared with no number, every major would pass.
  if (!Number.isInteger(minimum)) {
    throw new Error(`resolveJava was handed ${minimum} as the minimum Java feature release`);
  }

  if (configured) {
    const { major, refuses } = await probe(configured);
    if (major === null) {
      return { kind: 'configured-unusable', path: configured };
    }
    if (major < minimum) {
      return { kind: 'configured-too-old', path: configured, major };
    }
    if (refuses !== undefined) {
      return { kind: 'configured-refuses', path: configured, major, refuses };
    }
    return { kind: 'ok', path: configured, origin: 'setting', major };
  }

  const tried = [];
  for (const [origin, path] of [['managed', managed], ['java-home', javaHome], ['path', pathJava]]) {
    if (!path) {
      continue;
    }
    const probed = await probe(path);
    if (probed.major !== null && probed.major >= minimum && probed.refuses === undefined) {
      return { kind: 'ok', path, origin, major: probed.major };
    }
    tried.push({ origin, path, ...probed });
  }
  return { kind: 'not-found', tried };
}

module.exports = { parseSpecificationVersion, probeJava, resolveJava, runCommand };
