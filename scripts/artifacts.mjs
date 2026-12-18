// The build outputs this extension ships around, how a fetch puts them in place, and how a package
// is held to what the last fetch put there. scripts/fetch-artifacts.mjs and
// scripts/check-artifacts.mjs are each a few lines that call into here; everything they decide is
// here, taking the directory to work in and the way to download, so it is tested in-process.

import { createHash } from 'crypto';
import { mkdir, readFile, readdir, stat, writeFile } from 'fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'path';

/**
 * Each artifact: where the release puts it, where a local checkout is expected to put it, whether a
 * build makes it (in a target/ directory) or it is a source file, and where it goes here. The local
 * path is a hint, not a requirement (see `locate`). The server is the shaded
 * jar, which the release ships as souther-lsp.jar: the module's own souther-lsp.jar holds none of
 * its dependencies and does not run.
 */
export const ARTIFACTS = [
  {
    asset: 'souther-lsp.jar',
    local: 'souther-lsp/target/souther-lsp-all.jar',
    built: true,
    into: 'server/souther-lsp.jar',
  },
  {
    asset: 'souther.tmLanguage.json',
    local: 'souther-compiler/src/main/resources/souther/compiler/highlight/souther.tmLanguage.json',
    built: false,
    into: 'syntaxes/souther.tmLanguage.json',
  },
];

/**
 * The record of one fetch: where its artifacts came from, stated as a release or a checkout, and the
 * sha256 of each as it was put in place. A fetch writes it after it has put all of them, so when
 * every artifact in place matches it, every one came from that one fetch.
 */
export const RECORD = '.fetched.json';

const recordIn = (root) => join(root, RECORD);

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const southerVersionOf = async (root) => JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).southerVersion;

/**
 * What `npm run fetch` does in `root`: puts in place the build outputs of the checkout
 * SOUTHER_LOCAL names in `env`, or else of the release package.json's southerVersion names, of the
 * repository SOUTHER_REPO names (souther-lang/souther when it names none).
 */
export async function fetchInto(root, env, download) {
  if (env.SOUTHER_LOCAL) {
    return fromLocal(root, env.SOUTHER_LOCAL);
  }
  return fromRelease(root, env.SOUTHER_REPO ?? 'souther-lang/souther', await southerVersionOf(root), download);
}

/** What `vscode:prepublish` asks of `root`: `check` against package.json's southerVersion. */
export async function checkPackage(root) {
  return check(root, await southerVersionOf(root));
}

// The artifacts go together: the jar and the grammar of one release, or of one checkout. So each
// source below settles every artifact first, reading all of its bytes, and only then is any put in
// place (`putInPlace`). A failure while settling leaves what was there before, all of it; one while
// putting in place leaves bytes the record does not state, which `check` refuses to package.

/**
 * Puts the artifacts of the release `version` of `repository` in place under `root`, each held to
 * the digest the release's SHA256SUMS states for it. `download` takes a URL to its bytes.
 */
export async function fromRelease(root, repository, version, download) {
  if (!version) {
    throw new Error('package.json has no southerVersion to fetch');
  }
  const base = `https://github.com/${repository}/releases/download/v${version}`;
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
  await putInPlace(root, `${repository} v${version}`, settled, { release: version });
}

/** Puts the artifacts a build of the compiler checkout `checkout` made in place under `root`. */
export async function fromLocal(root, checkout) {
  const settled = [];
  for (const artifact of ARTIFACTS) {
    const source = await locate(checkout, artifact);
    settled.push({ artifact, from: source, bytes: await readFile(source) });
  }
  await putInPlace(root, `the checkout ${resolve(checkout)}`, settled, { checkout: resolve(checkout) });
}

/**
 * Puts each settled artifact in place, and only after all of them the record of this fetch. Until
 * then the record is the last whole fetch's, which the bytes now in place no longer all match.
 */
async function putInPlace(root, source, settled, from) {
  const record = { source, from, artifacts: {} };
  for (const { artifact, from: origin, bytes } of settled) {
    const target = join(root, artifact.into);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
    record.artifacts[artifact.into] = sha256(bytes);
    console.log(`${artifact.into} <- ${origin} (sha256 ${record.artifacts[artifact.into]})`);
  }
  await writeFile(recordIn(root), `${JSON.stringify(record, null, 2)}\n`);
}

/**
 * What `vscode:prepublish` asks before a VSIX is packaged from `root`: every artifact is in place
 * and is the bytes the record of the last fetch states, so the jar and the grammar packaged came
 * from that one fetch. A fetch that stopped while putting them in place left the record of the
 * fetch before, which what it did put in place does not match, and files from two fetches do not
 * both match one record. A fetch from a release has to be of the release `southerVersion` names;
 * one from a local checkout is packaged as it is. Where the fetch took them from is stated, never
 * read off a field that is missing. The first of these that does not hold ends this with an error.
 */
export async function check(root, southerVersion) {
  // A record that is missing or is not one is what a fetch writes; one that cannot be read is
  // reported as it is.
  const text = await readFile(recordIn(root), 'utf8').catch((error) => {
    if (error.code === 'ENOENT') {
      throw new Error(`no record of a whole fetch (${RECORD}): run npm run fetch`);
    }
    throw error;
  });
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    record = undefined;
  }
  if (typeof record !== 'object' || record === null) {
    throw new Error(`${RECORD} is not a record of a fetch: run npm run fetch`);
  }
  const from = record.from ?? {};
  if (typeof from.release === 'string') {
    if (!southerVersion) {
      throw new Error('package.json has no southerVersion to hold the artifacts of a release to');
    }
    if (from.release !== southerVersion) {
      throw new Error(`the artifacts are of Souther ${from.release}, and package.json names ${southerVersion}: run npm run fetch`);
    }
  } else if (typeof from.checkout !== 'string') {
    throw new Error(`${RECORD} says neither which release nor which checkout it was fetched from: run npm run fetch`);
  }
  // Asked of every artifact the package needs, so one the record leaves out has no digest to match.
  // A missing one is what a fetch puts right; a file that cannot be read for another reason is
  // reported as it is, since fetching again would not change it.
  for (const { into } of ARTIFACTS) {
    const actual = await readFile(join(root, into)).then(sha256, (error) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (actual === undefined || actual !== record.artifacts?.[into]) {
      throw new Error(`${into} is not what the fetch from ${record.source} put in place: run npm run fetch`);
    }
  }
  return record.source;
}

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
 * searched for the name only when it is not there: which module or package a file sits in is the
 * compiler repository's business, so a move over there is not a reason for this to stop working.
 * What a build makes is taken only from a target/ directory, and a source file only from outside
 * one, so neither a stray copy of a jar nor a build's older copy of a resource is taken for it; and
 * more than one such file is refused rather than one picked.
 */
async function locate(checkout, artifact) {
  const hinted = resolve(checkout, artifact.local);
  if (await exists(hinted)) return hinted;

  const name = basename(artifact.local);
  // A directory named target inside the checkout, whatever directories hold the checkout and
  // however SOUTHER_LOCAL was written.
  const inTarget = (path) => relative(resolve(checkout), resolve(path)).split(sep).includes('target');
  const found = (await walk(checkout, name)).filter((path) => inTarget(path) === artifact.built);
  const kind = artifact.built ? 'built' : 'source';
  if (found.length === 0) {
    throw new Error(`no ${kind} ${name} anywhere under ${checkout} (nor at ${artifact.local})`);
  }
  if (found.length > 1) {
    throw new Error(`more than one ${kind} ${name} under ${checkout}, and none at ${artifact.local}: ${found.join(', ')}`);
  }
  return found[0];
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
