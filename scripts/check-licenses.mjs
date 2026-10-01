#!/usr/bin/env node
// Fails when a production dependency uses a licence outside the policy (spec 04-quality.md §7).
import { spawnSync } from 'node:child_process';

import { findDisallowed } from './licenses.mjs';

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
