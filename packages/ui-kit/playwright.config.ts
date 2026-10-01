/// <reference types="node" />
import { defineConfig } from '@playwright/test';

// `pnpm --filter @freetable/ui-kit test:web`: the gallery in Chromium, light and dark (WP 0.3 acceptance criterion 5).
// Screenshots go to the repository's test-results/, which CI uploads.
export default defineConfig({
  testDir: './test',
  testMatch: /\.e2e\.ts$/,
  outputDir: '../../test-results/ui-kit',
  timeout: 60_000,
  retries: process.env['CI'] ? 1 : 0,
  reporter: 'list',
  use: { browserName: 'chromium' },
});
