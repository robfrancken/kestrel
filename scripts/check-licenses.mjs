#!/usr/bin/env node
// Fails when a production dependency uses a licence outside the policy (spec 04-quality.md §7), or when a work copied
// into the source (theming design §10) is outside it or its files lose its notice.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { BUNDLED_WORKS, bundledWorkProblems, findDisallowed } from './licenses.mjs';

const result = spawnSync('pnpm', ['licenses', 'list', '--prod', '--json'], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
  shell: process.platform === 'win32',
});
if (result.status !== 0) {
  console.error(result.stderr || 'pnpm licenses list failed');
  process.exit(result.status ?? 1);
}
const problems = findDisallowed(JSON.parse(result.stdout));
if (problems.length > 0) {
  console.error('Production dependencies with licences outside the policy (spec 04-quality.md §7):');
  for (const problem of problems)
    console.error(`  ${problem.name}@${problem.versions.join(', ')}: ${problem.license}`);
  process.exit(1);
}
console.log('All production dependencies use allowed licences.');

const root = fileURLToPath(new URL('..', import.meta.url));
const readFile = (/** @type {string} */ file) => {
  try {
    return readFileSync(path.join(root, file), 'utf8');
  } catch {
    return null;
  }
};
console.log('Works bundled in the source:');
for (const work of BUNDLED_WORKS)
  console.log(`  ${work.name} (${work.license}), ${work.notice}, ${work.url}`);
const bundled = bundledWorkProblems(BUNDLED_WORKS, readFile);
if (bundled.length > 0) {
  console.error('Bundled works with problems (theming design §10):');
  for (const problem of bundled) console.error(`  ${problem}`);
  process.exit(1);
}
