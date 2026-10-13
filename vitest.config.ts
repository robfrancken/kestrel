import { configDefaults, defineConfig } from 'vitest/config';

import { checkJobs } from './scripts/check-jobs.mjs';

// A UI package runs as a project of its own once it has its own vitest.config.ts (Vue plugin, happy-dom); the
// others (app, grid, sql-editor) run in the `packages` project below with Vitest's defaults until they add one.
// None of them has Docker-dependent tests.
const UI_PACKAGES = ['ui-kit', 'app', 'sql-editor', 'grid'];

export default defineConfig({
  test: {
    // Every project shares this cap; unset, Vitest picks the worker count (scripts/check-jobs.mjs).
    maxWorkers: checkJobs(),
    projects: [
      { test: { name: 'scripts', root: 'scripts', include: ['__tests__/**/*.test.mjs'] } },
      // The performance harness's own logic (WP 3.3); the benchmarks themselves run with `pnpm perf`.
      { test: { name: 'perf', root: 'perf', include: ['__tests__/**/*.test.ts'] } },
      // The requirement traceability scripts (WP 3.2); the end-to-end specs themselves run with `pnpm test:e2e`.
      { test: { name: 'e2e-traceability', root: 'e2e/traceability', include: ['__tests__/**/*.test.ts'] } },
      {
        test: {
          name: 'packages',
          root: 'packages',
          // Docker-dependent tests (driver conformance, SSH integration, core integration — spec
          // 04-quality.md §1) live under test/integration/ or use these suffixes, so `pnpm test`
          // stays runnable on every OS without Docker (see CONTRIBUTING.md "Decisions worth
          // knowing"). `pnpm test:integration` (WP 1.6) selects them instead.
          exclude: [
            ...configDefaults.exclude,
            '**/dist/**',
            '**/out/**',
            '**/test/integration/**',
            '**/*.integration.test.ts',
            '**/*.conformance.test.ts',
            ...UI_PACKAGES.map((name) => `${name}/**`),
          ],
        },
      },
      ...UI_PACKAGES.map((name) => `packages/${name}`),
      'apps/desktop',
      'tools/eslint-plugin',
      'test/env',
      'docs/site',
    ],
  },
});
