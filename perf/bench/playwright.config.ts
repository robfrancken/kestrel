import path from 'node:path';

import { defineConfig } from '@playwright/test';

// The benchmark harness (WP 3.3), started by `pnpm perf` (perf/run.ts) with PERF_IDS, PERF_RUNS and PERF_OUT. One
// worker, so benchmarks never compete with each other for the machine; no retries, so a slow run is never hidden.

export default defineConfig({
  testDir: __dirname,
  testMatch: /bench\.spec\.ts$/,
  outputDir: path.resolve(__dirname, '../../test-results/perf'),
  workers: 1,
  retries: 0,
  reporter: 'list',
});
