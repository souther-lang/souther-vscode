// What `vscode:prepublish` runs before a VSIX is packaged: every artifact is in place and is the
// bytes the record of the last fetch states, so the jar and the grammar packaged came from that one
// fetch. A fetch that stopped while putting them in place left the record of the fetch before, which
// what it did put in place does not match, and files from two fetches do not both match one record. The first artifact that does not hold ends this with an error.

import { readFile } from 'fs/promises';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

import { ARTIFACTS, RECORD, recordIn, sha256 } from './artifacts.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

let record;
try {
  record = JSON.parse(await readFile(recordIn(root), 'utf8'));
} catch (error) {
  throw new Error(`no record of a whole fetch (${RECORD}): run npm run fetch (${error.message})`);
}

// Asked of every artifact the package needs, so one the record leaves out has no digest to match.
for (const { into } of ARTIFACTS) {
  const actual = sha256(await readFile(join(root, into)));
  if (actual !== record.artifacts?.[into]) {
    throw new Error(`${into} is not what the fetch from ${record.source} put in place: run npm run fetch`);
  }
}
console.log(`the artifacts are the ones the fetch from ${record.source} put in place`);
