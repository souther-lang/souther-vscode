// What a language server jar says a JVM needs before it can run it. The jar carries this in
// META-INF/souther/tooling.json, written by the build that compiled it, so the Java it asks for and
// the flags it is started with are the ones that jar was built for — whichever jar is run, the
// bundled one or one `souther.server.jar` names.

'use strict';

const fs = require('fs');
const zlib = require('zlib');

const ENTRY = 'META-INF/souther/tooling.json';

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_ENTRY = 0x04034b50;

/** The bytes of `name` in the zip `archive`, or null when it holds no such entry. */
function entryOf(archive, name) {
  // The end record is the last thing in the file, followed only by a comment of at most 65535 bytes
  // whose length it states. A signature inside that comment is not the record: the length it would
  // state does not reach the end of the file.
  const earliest = Math.max(0, archive.length - 22 - 0xffff);
  let end = -1;
  for (let at = archive.length - 22; at >= earliest; at--) {
    if (archive.readUInt32LE(at) === END_OF_DIRECTORY
        && at + 22 + archive.readUInt16LE(at + 20) === archive.length) {
      end = at;
      break;
    }
  }
  if (end < 0) {
    throw new Error('it is not a zip');
  }
  const count = archive.readUInt16LE(end + 10);
  let at = archive.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) {
    throw new Error('it is a zip64, which this reads no entries of');
  }
  for (let i = 0; i < count; i++) {
    if (archive.readUInt32LE(at) !== DIRECTORY_ENTRY) {
      throw new Error('its directory is not where it says');
    }
    const method = archive.readUInt16LE(at + 10);
    const size = archive.readUInt32LE(at + 20);
    const nameLength = archive.readUInt16LE(at + 28);
    const rest = nameLength + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
    const local = archive.readUInt32LE(at + 42);
    if (archive.toString('utf8', at + 46, at + 46 + nameLength) === name) {
      if (archive.readUInt32LE(local) !== LOCAL_ENTRY) {
        throw new Error(`${name} is not where its directory says`);
      }
      const data = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
      const held = archive.subarray(data, data + size);
      switch (method) {
        case 0:
          return held;
        case 8:
          return zlib.inflateRawSync(held);
        default:
          throw new Error(`${name} is compressed by method ${method}, which this does not read`);
      }
    }
    at += 46 + rest;
  }
  return null;
}

/**
 * What the jar at `jar` needs of a JVM: `minimum`, the oldest Java feature release it runs on, and
 * `jvmArgs`, what the JVM is to be started with. Throws, naming what is wrong, when the jar does not
 * say both: a server started without what its build requires can fail on sources that compile
 * everywhere else.
 */
function toolingOf(jar) {
  let bytes;
  try {
    bytes = entryOf(fs.readFileSync(jar), ENTRY);
  } catch (error) {
    throw new Error(`${jar} cannot be read: ${error.message}`);
  }
  if (bytes === null) {
    throw new Error(`${jar} holds no ${ENTRY}, so it does not say what Java it needs`);
  }
  let java;
  try {
    java = JSON.parse(bytes.toString('utf8'))?.runtime?.java;
  } catch (error) {
    throw new Error(`${ENTRY} in ${jar} is not JSON: ${error.message}`);
  }
  const minimum = java?.minimumFeature;
  const jvmArgs = java?.requiredJvmArgs;
  if (!Number.isInteger(minimum) || minimum < 1) {
    throw new Error(`${ENTRY} in ${jar} states no Java feature release as runtime.java.minimumFeature`);
  }
  if (!Array.isArray(jvmArgs) || !jvmArgs.every((arg) => typeof arg === 'string' && arg.length > 0)) {
    throw new Error(`${ENTRY} in ${jar} states no list of flags as runtime.java.requiredJvmArgs`);
  }
  return { minimum, jvmArgs };
}

/**
 * Whether the jar at `jar` still states `tooling`, what `toolingOf` read from it before: false when
 * it now states anything else or cannot be read, as while it is being written.
 */
function stillStates(jar, tooling) {
  let now;
  try {
    now = toolingOf(jar);
  } catch {
    return false;
  }
  return now.minimum === tooling.minimum
    && now.jvmArgs.length === tooling.jvmArgs.length
    && now.jvmArgs.every((arg, at) => arg === tooling.jvmArgs[at]);
}

/**
 * How `java` runs the server `jar` with what `toolingOf` read from it, in the directory `cwd`. The
 * flags come before `-jar`: after it they would be the server's arguments, not the JVM's. `cwd` is
 * the directory the java probe ran in, so a `java` the OS looks up is looked up the same way.
 */
function launchOf(java, tooling, jar, cwd) {
  return { command: java, args: [...tooling.jvmArgs, '-jar', jar], options: { cwd } };
}

module.exports = { entryOf, launchOf, stillStates, toolingOf };
