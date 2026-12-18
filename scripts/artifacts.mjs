// The build outputs this extension ships around, and the record of what one fetch put in place.
// scripts/fetch-artifacts.mjs writes them and scripts/check-artifacts.mjs holds a package to them;
// both read the list and the record's shape from here.

import { createHash } from 'crypto';
import { join } from 'path';

/**
 * Each artifact: where the release puts it, where a local checkout is expected to put it, and where
 * it goes here. The local path is a hint, not a requirement (see `locate` in fetch-artifacts). The
 * server is the shaded jar, which the release ships as souther-lsp.jar: the module's own
 * souther-lsp.jar holds none of its dependencies and does not run.
 */
export const ARTIFACTS = [
  {
    asset: 'souther-lsp.jar',
    local: 'souther-lsp/target/souther-lsp-all.jar',
    into: 'server/souther-lsp.jar',
  },
  {
    asset: 'souther.tmLanguage.json',
    local: 'souther-compiler/src/main/resources/souther/compiler/highlight/souther.tmLanguage.json',
    into: 'syntaxes/souther.tmLanguage.json',
  },
];

/**
 * The record of one fetch: where its artifacts came from and the sha256 of each as it was put in
 * place. A fetch writes it after it has put all of them, so when every artifact in place matches
 * it, every one came from that one fetch.
 */
export const RECORD = '.fetched.json';

export const recordIn = (root) => join(root, RECORD);

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
