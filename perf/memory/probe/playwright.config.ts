import path from 'node:path';

import { defineConfig } from '@playwright/test';

// The PERF-2 memory probe (#62): one worker, no retries, like the benchmark harness.

export default defineConfig({
  testDir: __dirname,
  testMatch: /probe\.spec\.ts$/,
  outputDir: path.resolve(__dirname, '../../../test-results/perf-memory-pw'),
  workers: 1,
  retries: 0,
  reporter: 'list',
});
