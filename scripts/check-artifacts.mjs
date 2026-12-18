// What `vscode:prepublish` runs before a VSIX is packaged: the artifacts in place are the ones the
// last fetch put there, of the release package.json names (`checkPackage` in scripts/artifacts.mjs).

import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

import { checkPackage } from './artifacts.mjs';

const source = await checkPackage(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
console.log(`the artifacts are the ones the fetch from ${source} put in place`);
