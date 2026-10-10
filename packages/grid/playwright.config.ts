/// <reference types="node" />
import { defineConfig } from '@playwright/test';

// `pnpm --filter @suite/grid test:web`: the demo harness in Chromium (WP 1.9 acceptance criteria 1, 2 and 9).
// Screenshots go to the repository's test-results/, which CI uploads. The performance test measures frame
// timings, so the specs run one at a time.
export default defineConfig({
  testDir: './test/browser',
  testMatch: /\.spec\.ts$/,
  outputDir: '../../test-results/grid',
  timeout: 120_000,
  workers: 1,
  retries: process.env['CI'] ? 1 : 0,
  reporter: 'list',
  use: { browserName: 'chromium' },
});
