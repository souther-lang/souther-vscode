// Holds scripts/artifacts.mjs to what `npm run fetch` puts in place and what `vscode:prepublish`
// lets be packaged. Each case is one claim, in-process, from a state written straight to a
// temporary directory; the download is a table.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { checkPackage, fetchInto, RECORD } from '../scripts/artifacts.mjs';

const JAR = 'server/souther-lsp.jar';
const GRAMMAR = 'syntaxes/souther.tmLanguage.json';
const BASE = 'https://github.com/souther-lang/souther/releases/download/v9.9.9';
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/** A root whose package.json names 9.9.9, holding an old jar and grammar and a record of them fetched `from`, unless it is null. */
function root(from = { checkout: '/c' }) {
  const dir = mkdtempSync(join(tmpdir(), 'artifacts-'));
  names(dir, '9.9.9');
  mkdirSync(join(dir, 'server'));
  mkdirSync(join(dir, 'syntaxes'));
  writeFileSync(join(dir, JAR), 'old jar');
  writeFileSync(join(dir, GRAMMAR), 'old grammar');
  if (from !== null) {
    writeFileSync(join(dir, RECORD), JSON.stringify(
      { source: 'a fetch', from, artifacts: { [JAR]: sha256('old jar'), [GRAMMAR]: sha256('old grammar') } }));
  }
  return dir;
}

const names = (dir, version) => writeFileSync(join(dir, 'package.json'), JSON.stringify({ southerVersion: version }));

const inPlace = (dir) => [readFileSync(join(dir, JAR), 'utf8'), readFileSync(join(dir, GRAMMAR), 'utf8')];

/** souther-lang/souther's release 9.9.9 with a new jar and grammar, its SHA256SUMS stating `sums`. */
function release(sums = `${sha256('new jar')}  souther-lsp.jar\n${sha256('new grammar')}  souther.tmLanguage.json\n`) {
  const table = {
    [`${BASE}/SHA256SUMS`]: sums,
    [`${BASE}/souther-lsp.jar`]: 'new jar',
    [`${BASE}/souther.tmLanguage.json`]: 'new grammar',
  };
  return async (url) => {
    assert.ok(url in table, url);
    return Buffer.from(table[url]);
  };
}

/** A checkout holding a built jar, and the grammar unless `grammar` is false. */
function checkout(grammar = true) {
  const dir = mkdtempSync(join(tmpdir(), 'checkout-'));
  mkdirSync(join(dir, 'souther-lsp', 'target'), { recursive: true });
  writeFileSync(join(dir, 'souther-lsp', 'target', 'souther-lsp-all.jar'), 'checkout jar');
  if (grammar) {
    const highlight = join(dir, 'souther-compiler', 'src', 'main', 'resources', 'souther', 'compiler', 'highlight');
    mkdirSync(highlight, { recursive: true });
    writeFileSync(join(highlight, 'souther.tmLanguage.json'), 'checkout grammar');
  }
  return dir;
}

const packaged = (dir) => checkPackage(dir).then(() => true, () => false);

describe('a fetch', () => {
  it('puts the release package.json names in place, and it is packaged until package.json names another', async () => {
    const dir = root();
    await fetchInto(dir, {}, release());
    assert.deepEqual(inPlace(dir), ['new jar', 'new grammar']);
    assert.equal(await packaged(dir), true);
    names(dir, '9.9.10');
    assert.equal(await packaged(dir), false);
  });

  it('puts none of a release in place when one artifact is not what SHA256SUMS states', async () => {
    const dir = root();
    await assert.rejects(fetchInto(dir, {}, release(`${sha256('new jar')}  souther-lsp.jar\n${sha256('other')}  souther.tmLanguage.json\n`)),
      /souther\.tmLanguage\.json is not what the release's SHA256SUMS states/);
    assert.deepEqual(inPlace(dir), ['old jar', 'old grammar']);
  });

  it('puts none of a release in place when SHA256SUMS states no digest for one', async () => {
    const dir = root();
    await assert.rejects(fetchInto(dir, {}, release(`${sha256('new jar')}  souther-lsp.jar\n`)),
      /states no digest for souther\.tmLanguage\.json/);
    assert.deepEqual(inPlace(dir), ['old jar', 'old grammar']);
  });

  it('puts none of a checkout in place when one artifact is not in it', async () => {
    const dir = root();
    await assert.rejects(fetchInto(dir, { SOUTHER_LOCAL: checkout(false) }), /no souther\.tmLanguage\.json anywhere under/);
    assert.deepEqual(inPlace(dir), ['old jar', 'old grammar']);
  });

  it('puts the checkout SOUTHER_LOCAL names in place, and it is packaged whatever package.json names', async () => {
    const dir = root();
    await fetchInto(dir, { SOUTHER_LOCAL: checkout() });
    assert.deepEqual(inPlace(dir), ['checkout jar', 'checkout grammar']);
    names(dir, '9.9.10');
    assert.equal(await packaged(dir), true);
  });

  it('leaves nothing that is packaged when putting in place stops halfway', async () => {
    const dir = root();
    chmodSync(join(dir, GRAMMAR), 0o444);
    await assert.rejects(fetchInto(dir, {}, release()));
    assert.deepEqual(inPlace(dir), ['new jar', 'old grammar']);
    assert.equal(await packaged(dir), false);
  });
});

describe('what is packaged', () => {
  it('is nothing without a record', async () => {
    assert.equal(await packaged(root(null)), false);
  });

  it('is nothing by a record that does not say where it fetched from', async () => {
    assert.equal(await packaged(root({})), false);
  });
});
