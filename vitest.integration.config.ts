import { configDefaults, defineConfig } from 'vitest/config';

import { checkJobs } from './scripts/check-jobs.mjs';

// `pnpm test:integration` (spec 04-quality.md §1): the tests `pnpm test` leaves out because they need the shared
// Docker environment (`pnpm test:env:up`). A test opts in by its place or name: `test/integration/`,
// `*.integration.test.ts` or `*.conformance.test.ts`. Pass a path to run part of it:
// `pnpm test:integration packages/driver-postgres`.

export const INTEGRATION_INCLUDE = [
  'packages/*/test/integration/**/*.test.ts',
  'packages/**/*.integration.test.ts',
  'packages/**/*.conformance.test.ts',
];

export default defineConfig({
  test: {
    name: 'integration',
    include: INTEGRATION_INCLUDE,
    exclude: [...configDefaults.exclude, '**/dist/**', '**/out/**'],
    // Real servers: connecting, streaming and cancel cases are slower than unit tests.
    testTimeout: 60_000,
    hookTimeout: 120_000,
    // Unset, Vitest picks the worker count (scripts/check-jobs.mjs).
    maxWorkers: checkJobs(),
    // Until the first integration tests land, an empty run is a pass (CI's integration job runs it).
    passWithNoTests: true,
  },
});
