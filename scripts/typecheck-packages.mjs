#!/usr/bin/env node
// Type-checks every workspace package (the second half of `pnpm typecheck`), four at a time, or SUITE_CHECK_JOBS at a
// time when it's set (check-jobs.mjs). pnpm can't take its concurrency from that variable, and package.json scripts
// can't default one without POSIX shell syntax, which Windows lacks.
// Usage: pnpm typecheck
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

/**
 * How to start pnpm without a shell: the pnpm running this script puts its entry point, a JavaScript file or a native
 * binary, in `npm_execpath`. A bare `pnpm` from the PATH is the fallback, for running this file directly; on Windows
 * that's a `.cmd` shim, which only a shell could start.
 * @param {NodeJS.ProcessEnv} env
 * @returns {{ command: string, args: string[] }}
 */
export function pnpmCommand(env) {
  const entry = env['npm_execpath'];
  if (!entry || !/pnpm[^/\\]*$/i.test(entry)) return { command: 'pnpm', args: [] };
  return /\.[cm]?js$/.test(entry)
    ? { command: process.execPath, args: [entry] }
    : { command: entry, args: [] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let jobs;
  try {
    jobs = checkJobs();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(2);
  }
  const { command, args } = pnpmCommand(process.env);
  const child = spawn(command, [...args, ...typecheckArgs(jobs)], { stdio: 'inherit' });
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}
