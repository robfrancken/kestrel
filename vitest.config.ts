import { readdirSync } from 'node:fs';

import { configDefaults, defineConfig } from 'vitest/config';

import { checkJobs } from './scripts/check-jobs.mjs';

// A UI package runs as a project of its own from its own vitest.config.ts (Vue plugin, happy-dom). None of them has
// Docker-dependent tests.
const UI_PACKAGES = ['ui-kit', 'app', 'sql-editor', 'grid'];

// Every other folder in packages/ runs as a project named after the folder, with Vitest's defaults and the exclusions
// below, so `pnpm test` (turbo.json) can run and cache each package on its own: a package's `test` script is
// `vitest run --root ../.. --project <name>`.
const NODE_PACKAGES = readdirSync(new URL('packages', import.meta.url), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && !UI_PACKAGES.includes(entry.name))
  .map((entry) => entry.name);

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
      ...NODE_PACKAGES.map((name) => ({
        test: {
          name,
          root: `packages/${name}`,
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
            // The provisioning VM tests run only through `pnpm test:vm`, which sets SUITE_VM_STATE (test/vm/README.md).
            ...(process.env.SUITE_VM_STATE ? [] : ['**/test/vm/**']),
          ],
        },
      })),
      ...UI_PACKAGES.map((name) => `packages/${name}`),
      'apps/desktop',
      'tools/eslint-plugin',
      'test/env',
      'test/fake-github',
      'test/fake-gitlab',
      'docs/site',
    ],
  },
});
