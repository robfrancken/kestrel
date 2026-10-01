import { defineConfig } from '@playwright/test';

export default defineConfig({
  timeout: 60_000,
  retries: process.env['CI'] ? 1 : 0,
  workers: 1,
  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { trace: 'retain-on-failure' },
  projects: [
    { name: 'electron', testDir: './apps/desktop/test', testMatch: /smoke\.e2e\.ts$/ },
    { name: 'packaged', testDir: './apps/desktop/test', testMatch: /packaged\.e2e\.ts$/ },
    // WP 0.4 adds browser flow tests against the mock core here (`pnpm test:web`).
    { name: 'browser', testDir: './packages/app/test/browser', use: { browserName: 'chromium' } },
    // WP 2.9 adds the desktop end-to-end suite here (`pnpm test:e2e`).
    { name: 'e2e', testDir: './e2e' },
  ],
});
