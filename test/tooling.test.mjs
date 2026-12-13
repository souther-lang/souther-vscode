import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { deflateRawSync } from 'node:zlib';

import { toolingOf } from '../src/tooling.js';

/** A zip of `entries` ([name, text, deflated]), with `comment` after its directory. */
function zip(entries, comment = '') {
  const locals = [];
  const directory = [];
  let offset = 0;
  for (const [name, text, deflated] of entries) {
    const nameBytes = Buffer.from(name);
    const data = deflated ? deflateRawSync(Buffer.from(text)) : Buffer.from(text);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(deflated ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(Buffer.byteLength(text), 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(deflated ? 8 : 0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(Buffer.byteLength(text), 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    directory.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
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

  it('refuses a jar that does not say what it needs, and names it', () => {
    const cases = [
      zip([['a/B.class', 'x', true]]),
      zip([[ENTRY, stating({ requiredJvmArgs: [] }), true]]),
      zip([[ENTRY, stating({ minimumFeature: 25 }), true]]),
      zip([[ENTRY, stating({ minimumFeature: '25', requiredJvmArgs: [] }), true]]),
      zip([[ENTRY, '{', true]]),
      Buffer.from('not a zip'),
    ];
    for (const bytes of cases) {
      const jar = jarOf(bytes);
      assert.throws(() => toolingOf(jar), (error) => error.message.includes(jar));
    }
  });
});
