// Puts the two build outputs this extension ships around into place: the language server jar and
// the TextMate grammar. Both are produced by the compiler repository, so they are not committed
// here — they are downloaded from the release named by `southerVersion` in package.json, and each is
// held to the digest the release's SHA256SUMS states for it before it is put in place.
//
// Set SOUTHER_LOCAL to a checkout of the compiler repository to copy from its build outputs
// instead, which is what you want while changing the language and the extension together:
//
//   cd ../souther && mvn -pl souther-lsp -am package -DskipTests
//   cd ../souther-vscode && SOUTHER_LOCAL=../souther npm run fetch

import { mkdir, readFile, readdir, stat, writeFile } from 'fs/promises';
import { basename, dirname, join, resolve, sep } from 'path';
import { fileURLToPath } from 'url';

import { ARTIFACTS, recordIn, sha256 } from './artifacts.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

const repository = process.env.SOUTHER_REPO ?? 'souther-lang/souther';
const { southerVersion } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));

/** Directories a search never descends into. */
const SKIPPED = new Set(['.git', '.github', 'node_modules']);

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Every path under `dir` whose file name is `name`. */
async function walk(dir, name, found = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED.has(entry.name)) await walk(path, name, found);
    } else if (entry.name === name) {
      found.push(path);
    }
  }
  return found;
}

/**
 * Where `artifact` actually is in `checkout`. The hinted path is tried first, and the checkout is
 * searched for the asset's name only when it is not there. Which package a resource sits in is the
 * compiler repository's business, so a move over there is not a reason for this to stop working.
 */
async function locate(checkout, artifact) {
  const hinted = resolve(checkout, artifact.local);
  if (await exists(hinted)) return hinted;

  // Searched for under the name the checkout gives it, which is not always the release's. A build
  // copies resources into target/, so prefer a hit that is the source rather than a copy of it,
  // which may be older than what is on disk now.
  const name = basename(artifact.local);
  const found = await walk(checkout, name);
  const source = found.find((path) => !path.includes(`${sep}target${sep}`)) ?? found[0];
  if (!source) {
    throw new Error(`no ${name} anywhere under ${checkout} (nor at ${artifact.local})`);
  }
  return source;
}

// The artifacts go together: the jar and the grammar of one release, or of one checkout. So each
// source below settles every artifact first, reading all of its bytes, and only then is any put in
// place (`putInPlace`). A failure while settling leaves what was there before, all of it; one while
// putting in place leaves bytes the record does not state, which `vscode:prepublish` refuses to
// package (scripts/check-artifacts.mjs).

async function fromLocal(checkout) {
  const settled = [];
  for (const artifact of ARTIFACTS) {
    const source = await locate(checkout, artifact);
    settled.push({ artifact, from: source, bytes: await readFile(source) });
  }
  await putInPlace(`the checkout ${resolve(checkout)}`, settled, { checkout: resolve(checkout) });
}

/**
 * Puts each settled artifact in place, and only after all of them the record of this fetch. Until
 * then the record is the last whole fetch's, which the bytes now in place no longer all match.
 */
async function putInPlace(source, settled, from) {
  const record = { source, from, artifacts: {} };
  for (const { artifact, from, bytes } of settled) {
    const target = join(root, artifact.into);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
    record.artifacts[artifact.into] = sha256(bytes);
    console.log(`${artifact.into} <- ${from} (sha256 ${record.artifacts[artifact.into]})`);
  }
  await writeFile(recordIn(root), `${JSON.stringify(record, null, 2)}\n`);
}

async function fromRelease() {
  if (!southerVersion) {
    throw new Error('package.json has no southerVersion to fetch');
  }
  const base = `https://github.com/${repository}/releases/download/v${southerVersion}`;
  const digests = digestsIn(await download(`${base}/SHA256SUMS`));
  const settled = [];
  for (const artifact of ARTIFACTS) {
    const url = `${base}/${artifact.asset}`;
    const bytes = await download(url);
    const stated = digests.get(artifact.asset);
    if (!stated) {
      throw new Error(`the release's SHA256SUMS states no digest for ${artifact.asset}`);
    }
    const actual = sha256(bytes);
    if (actual !== stated) {
      throw new Error(`${url} is not what the release's SHA256SUMS states: ${actual}, not ${stated}`);
    }
    settled.push({ artifact, from: url, bytes });
  }
  await putInPlace(`${repository} v${southerVersion}`, settled, { release: southerVersion });
}

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${url} returned ${response.status}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

/** The digest of each name in a sha256sum listing: a digest, a space, a mode mark, the name. */
function digestsIn(listing) {
  const digests = new Map();
  for (const line of listing.toString('utf8').split('\n')) {
    const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(line.trimEnd());
    if (match) {
      digests.set(match[2], match[1]);
    }
  }
  return digests;
}

const checkout = process.env.SOUTHER_LOCAL;
if (checkout) {
  await fromLocal(checkout);
} else {
  await fromRelease();
}
