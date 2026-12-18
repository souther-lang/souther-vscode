import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { deflateRawSync } from 'node:zlib';

import { launchOf, stillStates, toolingOf } from '../src/tooling.js';

/**
 * A zip of `entries` ([name, text, deflated, shape]), with `comment` after its directory. `shape`
 * gives an entry the form a jar tool writes: `descriptor` leaves the sizes out of its local header
 * and puts them in a data descriptor after the data, so only the directory states them; `localExtra`
 * is a count of extra bytes in the local header alone, so it and the directory differ in length.
 */
function zip(entries, comment = '') {
  const locals = [];
  const directory = [];
  let offset = 0;
  for (const [name, text, deflated, { descriptor = false, localExtra = 0 } = {}] of entries) {
    const nameBytes = Buffer.from(name);
    const data = deflated ? deflateRawSync(Buffer.from(text)) : Buffer.from(text);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(descriptor ? 0x08 : 0, 6);
    local.writeUInt16LE(deflated ? 8 : 0, 8);
    if (!descriptor) {
      local.writeUInt32LE(data.length, 18);
      local.writeUInt32LE(Buffer.byteLength(text), 22);
    }
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(localExtra, 28);
    const sizes = Buffer.alloc(descriptor ? 16 : 0);
    if (descriptor) {
      sizes.writeUInt32LE(0x08074b50, 0);
      sizes.writeUInt32LE(data.length, 8);
      sizes.writeUInt32LE(Buffer.byteLength(text), 12);
    }
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(descriptor ? 0x08 : 0, 8);
    central.writeUInt16LE(deflated ? 8 : 0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(Buffer.byteLength(text), 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, Buffer.alloc(localExtra), data, sizes);
    directory.push(central, nameBytes);
    offset += 30 + nameBytes.length + localExtra + data.length + sizes.length;
  }
  const directoryBytes = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directoryBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(Buffer.byteLength(comment), 20);
  return Buffer.concat([...locals, directoryBytes, end, Buffer.from(comment)]);
}

const ENTRY = 'META-INF/souther/tooling.json';

const stating = (java) => JSON.stringify({ compilerVersion: '0.6.0', runtime: { java } });

function jarOf(bytes) {
  const jar = join(mkdtempSync(join(tmpdir(), 'tooling-')), 'server.jar');
  writeFileSync(jar, bytes);
  return jar;
}

describe('toolingOf', () => {
  it('reads what the jar states, compressed or stored, past a comment and other entries', () => {
    const java = { minimumFeature: 25, requiredJvmArgs: ['-Xss4m', '-XX:+UseCompactObjectHeaders'] };
    for (const deflated of [true, false]) {
      const jar = jarOf(zip([['a/B.class', 'x', true], [ENTRY, stating(java), deflated]], 'a comment'));
      assert.deepEqual(toolingOf(jar), { minimum: 25, jvmArgs: java.requiredJvmArgs });
    }
  });

  it('reads an entry as a jar tool writes it: sizes in the directory alone, extras of another length', () => {
    const java = { minimumFeature: 25, requiredJvmArgs: ['-Xss4m'] };
    for (const shape of [{ descriptor: true }, { localExtra: 12 }, { descriptor: true, localExtra: 12 }]) {
      const jar = jarOf(zip([['a/B.class', 'x', true, shape], [ENTRY, stating(java), true, shape]]));
      assert.deepEqual(toolingOf(jar), { minimum: 25, jvmArgs: java.requiredJvmArgs }, JSON.stringify(shape));
    }
  });

  it('takes the end record that states the comment after it, and not its signature in the comment', () => {
    const java = { minimumFeature: 25, requiredJvmArgs: ['-Xss4m'] };
    const jar = jarOf(zip([[ENTRY, stating(java), true]], 'PK\x05\x06 and the rest of a comment'));
    assert.deepEqual(toolingOf(jar), { minimum: 25, jvmArgs: java.requiredJvmArgs });
  });

  it('refuses a zip64, whose entries it does not read', () => {
    const bytes = zip([[ENTRY, stating({ minimumFeature: 25, requiredJvmArgs: [] }), true]]);
    bytes.writeUInt16LE(0xffff, bytes.length - 22 + 10);
    const jar = jarOf(bytes);
    assert.throws(() => toolingOf(jar), /zip64/);
  });

  it('refuses a jar that does not say what it needs, and names it', () => {
    const cases = [
      zip([['a/B.class', 'x', true]]),
      zip([[ENTRY, stating({ requiredJvmArgs: [] }), true]]),
      zip([[ENTRY, stating({ minimumFeature: 25 }), true]]),
      zip([[ENTRY, stating({ minimumFeature: '25', requiredJvmArgs: [] }), true]]),
      zip([[ENTRY, stating({ minimumFeature: 25, requiredJvmArgs: [''] }), true]]),
      zip([[ENTRY, '{', true]]),
      Buffer.from('not a zip'),
    ];
    for (const bytes of cases) {
      const jar = jarOf(bytes);
      assert.throws(() => toolingOf(jar), (error) => error.message.includes(jar));
    }
  });
});

describe('stillStates', () => {
  it('holds while the jar states the same, and not once it states other flags, another minimum, or nothing readable', () => {
    const java = { minimumFeature: 25, requiredJvmArgs: ['-Xss4m', '-Xa'] };
    const jar = jarOf(zip([[ENTRY, stating(java), true]]));
    const read = toolingOf(jar);
    const now = [stillStates(jar, read)];
    for (const changed of [
      { minimumFeature: 26, requiredJvmArgs: java.requiredJvmArgs },
      { minimumFeature: 25, requiredJvmArgs: ['-Xss4m'] },
      { minimumFeature: 25, requiredJvmArgs: ['-Xss4m', '-Xb'] },
      { minimumFeature: 25, requiredJvmArgs: ['-Xss4m', '-Xa', '-Xb'] },
    ]) {
      writeFileSync(jar, zip([[ENTRY, stating(changed), true]]));
      now.push(stillStates(jar, read));
    }
    writeFileSync(jar, 'half written');
    now.push(stillStates(jar, read));
    assert.deepEqual(now, [true, false, false, false, false, false]);
  });
});

describe('launchOf', () => {
  it('puts the flags the jar states before -jar, where the JVM reads them', () => {
    assert.deepEqual(launchOf('/opt/java', { minimum: 25, jvmArgs: ['-Xss4m', '-Xa'] }, '/s.jar', '/work'),
      { command: '/opt/java', args: ['-Xss4m', '-Xa', '-jar', '/s.jar'], options: { cwd: '/work' } });
  });
});
