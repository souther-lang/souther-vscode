// Runs scripts/attach-to-release.sh against a fake gh that keeps a release in a directory, from
// each state a release can be in when the attach job starts, and asks what the release holds and
// whether it was published.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'attach-to-release.sh');

// A gh that answers release view/create/upload/download/edit from $STATE: `exists` and `draft`
// files, and assets/<name>. Each call is appended to $STATE/calls.
const FAKE_GH = `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >>"$STATE/calls"
[[ "$1" == release ]] || exit 9
verb="$2"; shift 2
case "$verb" in
  view)
    [[ -f "$STATE/exists" ]] || { echo 'release not found' >&2; exit 1; }
    draft=false; [[ -f "$STATE/draft" ]] && draft=true
    names="$(ls "$STATE/assets" 2>/dev/null | jq -R . | jq -s -c 'map({name: .})')"
    echo "{\\"isDraft\\": $draft, \\"assets\\": $names}" ;;
  create)
    touch "$STATE/exists"; mkdir -p "$STATE/assets"
    [[ " $* " == *" --draft "* ]] && touch "$STATE/draft" ;;
  upload)
    [[ ! -f "$STATE/upload-fails" ]] || { echo 'upload failed' >&2; exit 1; }
    file="$2"; name="$(basename "$file")"
    [[ ! -e "$STATE/assets/$name" ]] || { echo 'already_exists' >&2; exit 1; }
    cp "$file" "$STATE/assets/$name" ;;
  download)
    while [[ $# -gt 0 ]]; do case "$1" in --pattern) pattern="$2"; shift 2 ;; --dir) dir="$2"; shift 2 ;; *) shift ;; esac; done
    [[ -f "$STATE/assets/$pattern" ]] || { echo 'no assets match the file pattern' >&2; exit 1; }
    mkdir -p "$dir"; cp "$STATE/assets/$pattern" "$dir/" ;;
  edit) [[ " $* " == *" --draft=false "* ]] && rm -f "$STATE/draft" ;;
  *) exit 9 ;;
esac
`;

/** A release in the state `release` names, and this run's VSIX; returns the paths. */
function setUp(release) {
  const root = mkdtempSync(join(tmpdir(), 'attach-'));
  const state = join(root, 'state');
  const bin = join(root, 'bin');
  mkdirSync(join(state, 'assets'), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), FAKE_GH);
  chmodSync(join(bin, 'gh'), 0o755);
  if (release.exists) writeFileSync(join(state, 'exists'), '');
  if (release.draft) writeFileSync(join(state, 'draft'), '');
  if (release.holds !== undefined) writeFileSync(join(state, 'assets', 'souther-1.0.0.vsix'), release.holds);
  if (release.uploadFails) writeFileSync(join(state, 'upload-fails'), '');
  const vsix = join(root, 'souther-1.0.0.vsix');
  writeFileSync(vsix, 'this run');
  return { root, state, bin, vsix };
}

function attach(release) {
  const at = setUp(release);
  const run = spawnSync('bash', [script, 'v1.0.0', at.vsix], {
    env: { ...process.env, PATH: `${at.bin}:${process.env.PATH}`, STATE: at.state, GITHUB_REPOSITORY: 'o/r' },
    encoding: 'utf8',
  });
  const asset = join(at.state, 'assets', 'souther-1.0.0.vsix');
  return {
    status: run.status,
    stderr: run.stderr,
    published: existsSync(join(at.state, 'exists')) && !existsSync(join(at.state, 'draft')),
    holds: existsSync(asset) ? readFileSync(asset, 'utf8') : undefined,
  };
}

describe('attach-to-release', { skip: process.platform === 'win32' && 'the attach job runs on ubuntu' }, () => {
  it('makes a release, puts the VSIX on it and publishes it', () => {
    const after = attach({});
    assert.equal(after.status, 0, after.stderr);
    assert.deepEqual([after.published, after.holds], [true, 'this run']);
  });

  it('leaves a release it made a draft when the upload fails', () => {
    const after = attach({ uploadFails: true });
    assert.notEqual(after.status, 0);
    assert.deepEqual([after.published, after.holds], [false, undefined]);
  });

  it('puts the VSIX on a draft and publishes it', () => {
    const after = attach({ exists: true, draft: true });
    assert.equal(after.status, 0, after.stderr);
    assert.deepEqual([after.published, after.holds], [true, 'this run']);
  });

  it('publishes a draft that holds these bytes already', () => {
    const after = attach({ exists: true, draft: true, holds: 'this run' });
    assert.equal(after.status, 0, after.stderr);
    assert.deepEqual([after.published, after.holds], [true, 'this run']);
  });

  it('leaves a draft holding other bytes a draft, with its bytes, and fails', () => {
    const after = attach({ exists: true, draft: true, holds: 'another run' });
    assert.notEqual(after.status, 0);
    assert.match(after.stderr, /holds a souther-1\.0\.0\.vsix with other bytes/);
    assert.deepEqual([after.published, after.holds], [false, 'another run']);
  });

  it('passes a published release that holds these bytes', () => {
    const after = attach({ exists: true, holds: 'this run' });
    assert.equal(after.status, 0, after.stderr);
    assert.deepEqual([after.published, after.holds], [true, 'this run']);
  });

  it('keeps the bytes of a published release that holds others, and fails', () => {
    const after = attach({ exists: true, holds: 'another run' });
    assert.notEqual(after.status, 0);
    assert.deepEqual([after.published, after.holds], [true, 'another run']);
  });

  it('puts the VSIX on a published release that has none', () => {
    const after = attach({ exists: true });
    assert.equal(after.status, 0, after.stderr);
    assert.deepEqual([after.published, after.holds], [true, 'this run']);
  });
});
