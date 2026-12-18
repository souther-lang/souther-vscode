// Where a path the user wrote is. Each path a setting names is resolved here, once, to a path that
// names the same file whatever directory reads it, and only that is handed on, so the existence
// check and the jar's metadata (read in the extension host) and the java probe and the server's
// launch (run as processes) read the same file. A bare command name such as `java` is left for the
// OS to look up: the probe and the launch run it in the same directory with the same environment,
// so the OS finds the same file for both. This module does not import the vscode API, so the rules
// are testable without an editor.

'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Whether `value` names one file whatever directory it is read from, read off how it is written. On
 * POSIX that is a path from `/`. On Windows it is one whose root names a drive or a share as well as
 * the root of it (`C:\`, `\\server\share\`): `\tools\x.jar` passes `isAbsolute` and is on the drive
 * of whatever directory reads it, and `C:x.jar` is in the directory C: was last in.
 */
function fullyAbsolute(value, paths = path) {
  if (!paths.isAbsolute(value)) {
    return false;
  }
  return paths.sep !== '\\' || paths.parse(value).root.length > 1;
}

/**
 * The path of the file the setting `name` names as `value`, or undefined when it is empty. A path
 * that is not fully absolute is read against `folder`, the workspace folder `usableFolder` gives;
 * with none it is refused, and so is a Windows path relative to a drive's own directory, since
 * nothing says where either is.
 */
function settingFile(name, value, folder, paths = path) {
  if (!value) {
    return undefined;
  }
  let file;
  if (fullyAbsolute(value, paths)) {
    file = paths.normalize(value);
  } else if (paths.sep === '\\' && /^[A-Za-z]:(?![\\/])/.test(value)) {
    throw new Error(`${name} is ${value}, which is relative to the directory its drive was last in; write the whole path`);
  } else if (paths.sep === '\\' && /^[\\/]{2}/.test(value)) {
    throw new Error(`${name} is ${value}, which starts as a network path and names no share; write the whole path`);
  } else if (!folder) {
    throw new Error(`${name} is the relative path ${value}, and the workspace has no first folder on this machine to read it from; write the whole path`);
  } else if (!fullyAbsolute(folder, paths)) {
    throw new Error(`${name} is the relative path ${value}, and the folder to read it from is ${folder}, itself relative`);
  } else {
    file = paths.resolve(folder, value);
  }
  // What every reader relies on, asked of the answer rather than of the way it was reached.
  if (!fullyAbsolute(file, paths)) {
    throw new Error(`${name} is ${value}, which does not name one file wherever it is read: ${file}`);
  }
  return file;
}

/**
 * The command the setting `name` names as `value`: a bare name such as `java` as it is, for the OS
 * to look up; anything with a directory or a drive in it is a file, as `settingFile` reads it.
 */
function settingCommand(name, value, folder, paths = path) {
  if (!value) {
    return undefined;
  }
  if (value.includes('/') || value.includes(paths.sep) || value.includes(':')) {
    return settingFile(name, value, folder, paths);
  }
  return value;
}

/**
 * The folder of the workspace a relative setting is read against and the java probe and the server
 * run in: the first one, when it is a `file:` folder that is a directory on this machine. Otherwise
 * undefined, and the caller runs in a directory of its own. A folder that is not there would make
 * every java look as if it does not run.
 */
function usableFolder(folders, isDirectory = directoryExists) {
  const first = folders?.[0]?.uri;
  return first?.scheme === 'file' && isDirectory(first.fsPath) ? first.fsPath : undefined;
}

function directoryExists(candidate) {
  return fs.statSync(candidate, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

module.exports = { fullyAbsolute, settingCommand, settingFile, usableFolder };
