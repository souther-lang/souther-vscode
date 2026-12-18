import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { fullyAbsolute, settingCommand, settingFile, usableFolder } from '../src/paths.js';

const posix = path.posix;
const windows = path.win32;
const folder = '/work/project';

describe('fullyAbsolute', () => {
  it('says so of a path that names one file wherever it is read', () => {
    assert.equal(fullyAbsolute('/opt/x.jar', posix), true);
    assert.equal(fullyAbsolute('D:\\tools\\x.jar', windows), true);
    assert.equal(fullyAbsolute('\\\\server\\share\\x.jar', windows), true);
  });

  it("does not of one that depends on the directory, whatever isAbsolute says", () => {
    assert.equal(fullyAbsolute('x.jar', posix), false);
    assert.equal(fullyAbsolute('../x.jar', posix), false);
    assert.equal(fullyAbsolute('lib/../../x.jar', posix), false);
    assert.equal(fullyAbsolute('\\tools\\x.jar', windows), false);
    assert.equal(windows.isAbsolute('\\tools\\x.jar'), true);
    for (const drive of ['C', 'D', 'E', 'Z']) {
      assert.equal(fullyAbsolute(`${drive}:x.jar`, windows), false, drive);
    }
    assert.equal(fullyAbsolute('..\\x.jar', windows), false);
  });
});

// Every way to write a path a setting may hold, read against each of these folders, either is
// refused or names one file wherever it is read: the folder's when it was relative, its own when
// not. That is what every reader of the answer relies on, asked of the answer for each.
describe('settingFile on every small case', () => {
  const cases = {
    posix: {
      paths: posix,
      folders: ['/work/project', '/', '/a/b/c'],
      values: ['x.jar', 'lib/x.jar', './x.jar', '../x.jar', '../../x.jar', 'lib/../../x.jar',
        '/opt/x.jar', '/opt/../x.jar', '//x.jar', '.', '..'],
    },
    windows: {
      paths: windows,
      folders: ['C:\\work\\project', 'D:\\', '\\\\server\\share\\dir'],
      values: ['x.jar', 'lib\\x.jar', '..\\x.jar', '..\\..\\x.jar', 'lib/../../x.jar', '\\tools\\x.jar',
        '/tools/x.jar', 'C:\\tools\\x.jar', 'E:\\x.jar', 'C:x.jar', 'E:x.jar', 'Z:..\\x.jar',
        '\\\\server\\share\\x.jar', '\\\\?\\C:\\x.jar', '//server/share/x.jar', '\\\\server', '\\\\server\\',
        '\\\\', '\\\\\\', '\\\\.', '\\\\.\\', '\\\\?', '\\\\?\\', '.', '..'],
    },
  };
  // A Windows value written as a network path is one, or is refused: never a path on a drive.
  const networkPath = (value, paths) => paths.sep === '\\' && /^[\\/]{2}/.test(value);
  for (const [system, { paths, folders, values }] of Object.entries(cases)) {
    it(`holds on ${system}`, () => {
      for (const value of values) {
        for (const base of folders) {
          let file;
          try {
            file = settingFile('souther.server.jar', value, base, paths);
          } catch {
            continue;
          }
          const at = `${value} against ${base}`;
          assert.equal(fullyAbsolute(file, paths), true, at);
          assert.equal(!networkPath(value, paths) || fullyAbsolute(value, paths), true, at);
          assert.equal(file, fullyAbsolute(value, paths) ? paths.normalize(value) : paths.resolve(base, value), at);
        }
      }
    });
  }

  it('refuses each relative path when there is no folder, and a drive-relative one always', () => {
    for (const value of ['x.jar', '../x.jar', 'lib/../../x.jar']) {
      assert.throws(() => settingFile('souther.server.jar', value, undefined, posix), /no first folder/, value);
    }
    for (const value of ['C:x.jar', 'E:x.jar', 'Z:..\\x.jar']) {
      assert.throws(() => settingFile('souther.server.jar', value, 'C:\\work', windows), /relative to the directory its drive/, value);
    }
  });

  it('refuses to read against a folder that is itself relative', () => {
    assert.throws(() => settingFile('souther.server.jar', 'x.jar', 'work', posix), /itself relative/);
  });
});

describe('settingFile', () => {
  it('reads nothing into an empty setting', () => {
    assert.equal(settingFile('souther.server.jar', '', folder, posix), undefined);
    assert.equal(settingFile('souther.server.jar', undefined, folder, posix), undefined);
  });

  it('keeps a whole path, normalized, with or without a folder open', () => {
    assert.equal(settingFile('souther.server.jar', '/opt/souther/../souther/server.jar', folder, posix),
      '/opt/souther/server.jar');
    assert.equal(settingFile('souther.server.jar', '/opt/souther/server.jar', undefined, posix),
      '/opt/souther/server.jar');
    assert.equal(settingFile('souther.server.jar', 'D:\\souther\\server.jar', undefined, windows),
      'D:\\souther\\server.jar');
  });

  it('reads a relative path against the folder', () => {
    assert.equal(settingFile('souther.server.jar', 'lib/server.jar', folder, posix), '/work/project/lib/server.jar');
  });

  it("reads a Windows path from the drive's root against the folder's drive", () => {
    assert.equal(settingFile('souther.server.jar', '\\tools\\server.jar', 'D:\\work', windows), 'D:\\tools\\server.jar');
  });

  it('refuses a Windows path relative to a drive', () => {
    assert.throws(() => settingFile('souther.server.jar', 'C:server.jar', 'D:\\work', windows),
      /souther\.server\.jar is C:server\.jar, which is relative to the directory its drive was last in/);
  });

  it('refuses a relative path with no folder open', () => {
    assert.throws(() => settingFile('souther.server.jar', 'server.jar', undefined, posix),
      /souther\.server\.jar is the relative path server\.jar, and the workspace has no first folder on this machine/);
    assert.throws(() => settingFile('souther.server.jar', '\\tools\\server.jar', undefined, windows),
      /no first folder on this machine/);
  });
});

describe('settingCommand', () => {
  it('leaves a bare name for the OS to look up', () => {
    assert.equal(settingCommand('souther.server.java', 'java', undefined, posix), 'java');
    assert.equal(settingCommand('souther.server.java', 'java.exe', 'C:\\work', windows), 'java.exe');
  });

  it('reads a name with a directory or a drive in it as a file', () => {
    assert.equal(settingCommand('souther.server.java', './jdk/bin/java', folder, posix), '/work/project/jdk/bin/java');
    assert.equal(settingCommand('souther.server.java', 'jdk\\bin\\java.exe', 'C:\\work', windows), 'C:\\work\\jdk\\bin\\java.exe');
    assert.equal(settingCommand('souther.server.java', 'jdk/bin/java.exe', 'C:\\work', windows), 'C:\\work\\jdk\\bin\\java.exe');
    assert.throws(() => settingCommand('souther.server.java', 'C:java.exe', 'D:\\work', windows),
      /relative to the directory its drive was last in/);
  });

  it('reads nothing into an empty setting', () => {
    assert.equal(settingCommand('souther.server.java', '', folder, posix), undefined);
  });
});

describe('usableFolder', () => {
  const folderAt = (scheme, fsPath) => ({ uri: { scheme, fsPath } });
  const directories = (...paths) => (candidate) => paths.includes(candidate);

  it('is the first folder when it is a directory on this machine', () => {
    assert.equal(usableFolder([folderAt('file', '/work/a'), folderAt('file', '/work/b')], directories('/work/a', '/work/b')),
      '/work/a');
  });

  it('is none when the first folder is not there, even if another is', () => {
    assert.equal(usableFolder([folderAt('file', '/work/gone'), folderAt('file', '/work/b')], directories('/work/b')),
      undefined);
  });

  it('is none for a folder that is not a file: one', () => {
    assert.equal(usableFolder([folderAt('vscode-remote', '/work/a')], directories('/work/a')), undefined);
  });

  it('is none with no folder open', () => {
    assert.equal(usableFolder(undefined, directories('/work/a')), undefined);
    assert.equal(usableFolder([], directories('/work/a')), undefined);
  });
});
