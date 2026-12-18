// Holds what package.json says the extension runs on to what runs it. `engines.vscode` admits a
// VS Code only if every package the extension ships admits it too, and the oldest VS Code it admits
// runs extensions on the Node .github/host-node-version names, which CI runs the tests on: so a
// package or a line of the extension's own needing a newer one is caught.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import semver from 'semver';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(join(root, file), 'utf8');

/**
 * The Node each VS Code runs extensions on, by its oldest release: one from the release notes,
 * https://code.visualstudio.com/updates/v1_82 (Electron 25, Node.js 18.15.0). A VS Code that
 * `engines.vscode` admits as its oldest needs an entry here.
 */
const HOST_NODE = { '1.82.0': '18.15.0' };

const { engines } = JSON.parse(read('package.json'));
const oldest = semver.minVersion(engines.vscode).version;

/** Every package the extension ships: what the lock installs that is not for development alone. */
const shipped = Object.entries(JSON.parse(read('package-lock.json')).packages)
  .filter(([at, entry]) => at !== '' && !entry.dev);

describe('engines', () => {
  it('names the Node the oldest VS Code it admits runs it on, which CI runs the tests on', () => {
    assert.equal(read('.github/host-node-version').trim(), HOST_NODE[oldest], `the Node VS Code ${oldest} runs extensions on`);
  });

  it('admits no VS Code a package it ships does not, and no Node either', () => {
    const refusing = shipped.flatMap(([at, entry]) => [
      ...(entry.engines?.vscode && !semver.subset(engines.vscode, entry.engines.vscode)
        ? [`${at} needs VS Code ${entry.engines.vscode}`] : []),
      ...(entry.engines?.node && !semver.satisfies(HOST_NODE[oldest], entry.engines.node)
        ? [`${at} needs Node ${entry.engines.node}`] : []),
    ]);
    assert.deepEqual(refusing, []);
    assert.ok(shipped.some(([, entry]) => entry.engines?.vscode), 'a package it ships states the VS Code it needs');
  });
});
