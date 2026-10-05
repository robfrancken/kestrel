/// <reference types="node" />
import { defineConfig } from '@playwright/test';

// `pnpm --filter @suite/sql-editor test:web`: the demo harness in Chromium (WP 1.10 acceptance criteria 1, 2, 4, 6).
// Screenshots go to the repository's test-results/, which CI uploads.
export default defineConfig({
  testDir: './test/browser',
  testMatch: /\.spec\.ts$/,
  outputDir: '../../test-results/sql-editor',
  timeout: 60_000,
  retries: process.env['CI'] ? 1 : 0,
  reporter: 'list',
  use: { browserName: 'chromium' },
});
