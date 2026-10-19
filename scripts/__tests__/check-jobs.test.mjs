import { afterEach, describe, expect, it, vi } from 'vitest';

import { checkJobs } from '../check-jobs.mjs';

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
