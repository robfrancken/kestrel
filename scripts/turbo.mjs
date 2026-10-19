#!/usr/bin/env node
// Runs Turborepo for the checks it caches (`pnpm lint`, `typecheck`, `test`, `test:contract`, `test:web` and `build`):
// turbo.json lists what each task's result depends on, and a task whose inputs haven't changed replays its last result
// instead of running again. This script turns turbo's telemetry off and runs at most SUITE_CHECK_JOBS tasks at a time
// (check-jobs.mjs), four when it's unset, unless the arguments set --concurrency. A package.json script can do neither
// without POSIX shell syntax, which Windows lacks.
// Usage: node scripts/turbo.mjs run <task>... [turbo options]
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

import { checkJobs } from './check-jobs.mjs';

/**
 * turbo's arguments: `args` with SUITE_CHECK_JOBS (or four) as the concurrency, unless `args` sets one. Arguments after
 * `--` belong to the tasks, so the concurrency goes before them.
 * @param {string[]} args
 * @param {number | undefined} jobs SUITE_CHECK_JOBS, when it's set
 * @returns {string[]}
 */
export function turboArgs(args, jobs) {
  const end = args.includes('--') ? args.indexOf('--') : args.length;
  if (args.slice(0, end).some((arg) => /^--concurrency(=|$)/.test(arg))) return args;
  return [...args.slice(0, end), `--concurrency=${jobs ?? 4}`, ...args.slice(end)];
}

/**
 * turbo's environment: this one, with telemetry off (turbo.json has no setting for it).
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv}
 */
export function turboEnv(env) {
  return { ...env, TURBO_TELEMETRY_DISABLED: '1' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let jobs;
  try {
    jobs = checkJobs();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(2);
  }
  // turbo's own launcher, a Node script that starts the binary for this platform; run with Node, it needs no shell.
  const turbo = createRequire(import.meta.url).resolve('turbo');
  const child = spawn(process.execPath, [turbo, ...turboArgs(process.argv.slice(2), jobs)], {
    stdio: 'inherit',
    env: turboEnv(process.env),
  });
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}
