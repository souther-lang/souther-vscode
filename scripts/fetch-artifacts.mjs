// Puts the two build outputs this extension ships around into place: the language server jar and
// the TextMate grammar. Both are produced by the compiler repository, so they are not committed
// here — they are downloaded from the release named by `southerVersion` in package.json, and each is
// held to the digest the release's SHA256SUMS states for it before it is put in place
// (`fetchInto` in scripts/artifacts.mjs).
//
// Set SOUTHER_LOCAL to a checkout of the compiler repository to copy from its build outputs
// instead, which is what you want while changing the language and the extension together:
//
//   cd ../souther && mvn -pl souther-lsp -am package -DskipTests
//   cd ../souther-vscode && SOUTHER_LOCAL=../souther npm run fetch

import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

import { fetchInto } from './artifacts.mjs';

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${url} returned ${response.status}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

await fetchInto(resolve(dirname(fileURLToPath(import.meta.url)), '..'), process.env, download);
