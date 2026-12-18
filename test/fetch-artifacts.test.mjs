// Runs scripts/fetch-artifacts.mjs and scripts/check-artifacts.mjs (what `vscode:prepublish` runs)
// as they are run, in a copy of the repository's layout, with fetch answering from a table, and asks
// what is in place afterwards and whether it would be packaged.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scripts = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const JAR = 'server/souther-lsp.jar';
const GRAMMAR = 'syntaxes/souther.tmLanguage.json';

// Replaces fetch with one that answers each URL from FAKE_RELEASE, a JSON table of URL to text.
const FAKE_FETCH = `
const table = JSON.parse(process.env.FAKE_RELEASE);
globalThis.fetch = async (url) => url in table
  ? new Response(table[url])
  : new Response('', { status: 404 });
`;

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/** A copy of the layout with an old jar and grammar in place and no record; returns its root. */
function layout() {
  const root = mkdtempSync(join(tmpdir(), 'fetch-artifacts-'));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'server'));
  mkdirSync(join(root, 'syntaxes'));
  for (const script of ['artifacts.mjs', 'fetch-artifacts.mjs', 'check-artifacts.mjs']) {
    copyFileSync(join(scripts, script), join(root, 'scripts', script));
  }
  writeFileSync(join(root, 'package.json'), JSON.stringify({ southerVersion: '9.9.9' }));
  writeFileSync(join(root, 'fake-fetch.mjs'), FAKE_FETCH);
  writeFileSync(join(root, JAR), 'old jar');
  writeFileSync(join(root, GRAMMAR), 'old grammar');
  return root;
}

// The environment is the test's own but for what a process needs to run (on Windows more than the
// PATH), so a SOUTHER_* in the shell does not reach the script.
function node(root, args, env) {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('SOUTHER_')));
  return spawnSync(process.execPath, args,
    { env: { ...inherited, FAKE_RELEASE: '{}', ...env }, encoding: 'utf8' });
}

const fetchInto = (root, env) =>
  // --import takes a module's URL, not a path: a Windows drive or a `#` in a path would be read as
  // part of a URL.
  node(root, ['--import', pathToFileURL(join(root, 'fake-fetch.mjs')).href, join(root, 'scripts', 'fetch-artifacts.mjs')], env);

/** Whether `vscode:prepublish` would let what is in `root` be packaged. */
const packageable = (root) => node(root, [join(root, 'scripts', 'check-artifacts.mjs')]).status === 0;

const inPlace = (root) => [readFileSync(join(root, JAR), 'utf8'), readFileSync(join(root, GRAMMAR), 'utf8')];

/** The release 9.9.9 with the new jar and grammar, and a SHA256SUMS stating `grammarDigest`. */
function release(grammarDigest = sha256('new grammar')) {
  const base = 'https://github.com/souther-lang/souther/releases/download/v9.9.9';
  return JSON.stringify({
    [`${base}/SHA256SUMS`]: `${sha256('new jar')}  souther-lsp.jar\n${grammarDigest}  souther.tmLanguage.json\n`,
    [`${base}/souther-lsp.jar`]: 'new jar',
    [`${base}/souther.tmLanguage.json`]: 'new grammar',
  });
}

/** A checkout holding a jar, and a grammar unless `grammar` is false. */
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

describe('fetch-artifacts', () => {
  it('puts the release in place when every artifact is what it states, and it is packaged', () => {
    const root = layout();
    const run = fetchInto(root, { FAKE_RELEASE: release() });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(inPlace(root), ['new jar', 'new grammar']);
    assert.equal(packageable(root), true);
  });

  it('puts a checkout in place, and it is packaged', () => {
    const root = layout();
    const run = fetchInto(root, { SOUTHER_LOCAL: checkout() });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(inPlace(root), ['checkout jar', 'checkout grammar']);
    assert.equal(packageable(root), true);
  });

  it('puts none of the release in place when one artifact is not what it states', () => {
    const root = layout();
    const run = fetchInto(root, { FAKE_RELEASE: release(sha256('other grammar')) });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /souther\.tmLanguage\.json is not what the release's SHA256SUMS states/);
    assert.deepEqual(inPlace(root), ['old jar', 'old grammar']);
  });

  it('puts none of a checkout in place when one artifact is not in it', () => {
    const root = layout();
    const run = fetchInto(root, { SOUTHER_LOCAL: checkout(false) });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /no souther\.tmLanguage\.json anywhere under/);
    assert.deepEqual(inPlace(root), ['old jar', 'old grammar']);
  });

  it('leaves nothing that is packaged when putting in place stops halfway', () => {
    const root = layout();
    assert.equal(fetchInto(root, { SOUTHER_LOCAL: checkout() }).status, 0);
    chmodSync(join(root, GRAMMAR), 0o444);
    const run = fetchInto(root, { FAKE_RELEASE: release() });
    assert.notEqual(run.status, 0);
    assert.deepEqual(inPlace(root), ['new jar', 'checkout grammar']);
    assert.equal(packageable(root), false);
  });

  it('does not package what no fetch put in place, nor what two fetches did', () => {
    const root = layout();
    assert.equal(packageable(root), false);
    assert.equal(fetchInto(root, { FAKE_RELEASE: release() }).status, 0);
    writeFileSync(join(root, GRAMMAR), 'checkout grammar');
    assert.equal(packageable(root), false);
  });

  it('does not package a release other than the one package.json names', () => {
    const root = layout();
    assert.equal(fetchInto(root, { FAKE_RELEASE: release() }).status, 0);
    writeFileSync(join(root, 'package.json'), JSON.stringify({ southerVersion: '9.9.10' }));
    assert.equal(packageable(root), false);
  });

  it('packages a checkout whatever package.json names', () => {
    const root = layout();
    assert.equal(fetchInto(root, { SOUTHER_LOCAL: checkout() }).status, 0);
    writeFileSync(join(root, 'package.json'), JSON.stringify({ southerVersion: '9.9.10' }));
    assert.equal(packageable(root), true);
  });

  it('does not package by a record that does not say where it fetched from', () => {
    const root = layout();
    assert.equal(fetchInto(root, { FAKE_RELEASE: release() }).status, 0);
    const record = JSON.parse(readFileSync(join(root, '.fetched.json'), 'utf8'));
    delete record.from;
    writeFileSync(join(root, '.fetched.json'), JSON.stringify(record));
    assert.equal(packageable(root), false);
  });

  it('does not package what a record leaves out', () => {
    const root = layout();
    assert.equal(fetchInto(root, { FAKE_RELEASE: release() }).status, 0);
    writeFileSync(join(root, '.fetched.json'),
      JSON.stringify({ source: 'a fetch of the jar alone', artifacts: { [JAR]: sha256('new jar') } }));
    assert.equal(packageable(root), false);
  });
});
