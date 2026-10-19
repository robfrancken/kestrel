import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { checkJobs } from '../check-jobs.mjs';
import { pnpmCommand, typecheckArgs } from '../typecheck-packages.mjs';

const typecheckScript = fileURLToPath(new URL('../typecheck-packages.mjs', import.meta.url));

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('checkJobs (SUITE_CHECK_JOBS)', () => {
  it('is undefined when the variable is unset or empty, so each tool keeps its default', () => {
    expect(checkJobs({})).toBeUndefined();
    expect(checkJobs({ SUITE_CHECK_JOBS: '' })).toBeUndefined();
  });

  it.each([
    ['1', 1],
    ['2', 2],
    ['16', 16],
  ])('reads %s as %i', (value, jobs) => {
    expect(checkJobs({ SUITE_CHECK_JOBS: value })).toBe(jobs);
  });

  it.each(['0', '-1', 'abc', '2.5', ' 2', '2x', '1e3', '0x2'])(
    'rejects %j with an error naming the variable',
    (value) => {
      expect(() => checkJobs({ SUITE_CHECK_JOBS: value })).toThrow(
        `SUITE_CHECK_JOBS must be a whole number of 1 or more, such as 2 (got ${JSON.stringify(value)}).`,
      );
    },
  );

  it('reads process.env by default', () => {
    vi.stubEnv('SUITE_CHECK_JOBS', '3');
    expect(checkJobs()).toBe(3);
  });
});

describe('typecheck-packages', () => {
  it('checks four packages at once by default and SUITE_CHECK_JOBS at once when set', () => {
    expect(typecheckArgs(undefined)).toEqual(['-r', '--workspace-concurrency=4', 'run', 'typecheck']);
    expect(typecheckArgs(2)).toEqual(['-r', '--workspace-concurrency=2', 'run', 'typecheck']);
  });

  it.each([
    [
      '/home/me/.cache/node/corepack/v1/pnpm/12.8.1/pnpm-native',
      ['/home/me/.cache/node/corepack/v1/pnpm/12.8.1/pnpm-native', []],
    ],
    ['C:\\Users\\me\\AppData\\Local\\pnpm\\pnpm.exe', ['C:\\Users\\me\\AppData\\Local\\pnpm\\pnpm.exe', []]],
    [
      '/usr/lib/node_modules/pnpm/bin/pnpm.cjs',
      [process.execPath, ['/usr/lib/node_modules/pnpm/bin/pnpm.cjs']],
    ],
  ])('starts the pnpm running it (%s) without a shell', (entry, [command, args]) => {
    expect(pnpmCommand({ npm_execpath: entry })).toEqual({ command, args });
  });

  it.each([undefined, '/usr/lib/node_modules/npm/bin/npm-cli.js'])(
    'falls back to pnpm on the PATH when npm_execpath is %s',
    (entry) => {
      expect(pnpmCommand({ npm_execpath: entry })).toEqual({ command: 'pnpm', args: [] });
    },
  );

  it('fails fast on an invalid value, before running pnpm', () => {
    const result = spawnSync(process.execPath, [typecheckScript], {
      encoding: 'utf8',
      env: { ...process.env, SUITE_CHECK_JOBS: 'abc' },
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr.trim()).toBe(
      'SUITE_CHECK_JOBS must be a whole number of 1 or more, such as 2 (got "abc").',
    );
  });
});

describe('the check configs follow SUITE_CHECK_JOBS', () => {
  /** Loads a config fresh, with SUITE_CHECK_JOBS set to `value` (or unset). */
  async function loadConfig(file, value) {
    vi.stubEnv('SUITE_CHECK_JOBS', value);
    vi.resetModules();
    return (await import(new URL(`../../${file}`, import.meta.url).href)).default;
  }

  it.each(['vitest.config.ts', 'vitest.integration.config.ts'])(
    '%s keeps Vitest’s default workers when unset and caps them when set',
    async (file) => {
      expect((await loadConfig(file, undefined)).test.maxWorkers).toBeUndefined();
      expect((await loadConfig(file, '2')).test.maxWorkers).toBe(2);
    },
  );

  it('playwright.config.ts runs e2e with two workers and the browser suite with three by default, SUITE_CHECK_JOBS when set', async () => {
    const workers = (config) =>
      Object.fromEntries(config.projects.map((project) => [project.name, project.workers ?? config.workers]));

    const defaults = await loadConfig('playwright.config.ts', undefined);
    expect(workers(defaults)).toEqual({
      electron: 1,
      packaged: 1,
      browser: 3,
      'browser-perf': 1,
      e2e: 2,
    });
    // The config's total caps every project, so it must leave room for the largest share.
    expect(defaults.workers).toBe(3);
    const capped = await loadConfig('playwright.config.ts', '2');
    expect(workers(capped)).toMatchObject({ electron: 1, browser: 2, 'browser-perf': 1, e2e: 2 });
    expect(capped.workers).toBe(2);
  });
});
