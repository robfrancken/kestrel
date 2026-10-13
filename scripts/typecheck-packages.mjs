#!/usr/bin/env node
// Type-checks every workspace package (the second half of `pnpm typecheck`), four at a time, or SUITE_CHECK_JOBS at a
// time when it's set (check-jobs.mjs). pnpm can't take its concurrency from that variable, and package.json scripts
// can't default one without POSIX shell syntax, which Windows lacks.
// Usage: node scripts/typecheck-packages.mjs
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import { checkJobs } from './check-jobs.mjs';

/**
 * pnpm's arguments for type-checking every workspace package.
 * @param {number | undefined} jobs SUITE_CHECK_JOBS, when it's set
 * @returns {string[]}
 */
export function typecheckArgs(jobs) {
  return ['-r', `--workspace-concurrency=${jobs ?? 4}`, 'run', 'typecheck'];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let jobs;
  try {
    jobs = checkJobs();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(2);
  }
  // Windows needs a shell to find pnpm's `.cmd` shim; the arguments are fixed apart from a validated number.
  const child = spawn('pnpm', typecheckArgs(jobs), { stdio: 'inherit', shell: process.platform === 'win32' });
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}
