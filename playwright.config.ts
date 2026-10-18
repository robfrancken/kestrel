import { defineConfig } from '@playwright/test';

import { checkJobs } from './scripts/check-jobs.mjs';

// `pnpm test:e2e` runs two Electron apps at once, or SUITE_CHECK_JOBS when it's set (scripts/check-jobs.mjs).
const E2E_WORKERS = checkJobs() ?? 2;
// The app's browser suite (`pnpm --filter @suite/app test:web`) runs three tests at once, or SUITE_CHECK_JOBS.
const BROWSER_WORKERS = checkJobs() ?? 3;
// Browser specs that measure time or memory carry this tag: they run in browser-perf, one at a time after the rest
// of the suite, so nothing else in it competes for the machine while they measure (test/browser/README.md in the app).
const PERF = /@perf\b/;

export default defineConfig({
  timeout: 60_000,
  retries: process.env['CI'] ? 1 : 0,
  // The total. electron, packaged and browser-perf run one test at a time; browser and e2e set their own share.
  workers: Math.max(E2E_WORKERS, BROWSER_WORKERS),
  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { trace: 'retain-on-failure' },
  projects: [
    { name: 'electron', testDir: './apps/desktop/test', testMatch: /smoke\.e2e\.ts$/, workers: 1 },
    { name: 'packaged', testDir: './apps/desktop/test', testMatch: /packaged\.e2e\.ts$/, workers: 1 },
    // WP 0.4 adds browser flow tests against the mock core here (`pnpm test:web`).
    {
      name: 'browser',
      testDir: './packages/app/test/browser',
      use: { browserName: 'chromium' },
      fullyParallel: true,
      workers: BROWSER_WORKERS,
      grepInvert: PERF,
    },
    {
      name: 'browser-perf',
      testDir: './packages/app/test/browser',
      use: { browserName: 'chromium' },
      grep: PERF,
      workers: 1,
      dependencies: ['browser'],
    },
    // The desktop end-to-end suite (WP 2.9, `pnpm test:e2e`). The app fixture (e2e/fixtures) records the app's
    // trace, screenshots, videos and logs and attaches them to failed tests; Playwright's own `use` options don't
    // reach an Electron app. A launch takes a few seconds per test, longer on a busy CI runner.
    {
      name: 'e2e',
      testDir: './e2e',
      // Only specs: e2e/traceability/__tests__ holds Vitest tests (WP 3.2).
      testMatch: '**/*.spec.ts',
      timeout: 120_000,
      retries: process.env['CI'] ? 1 : 0,
      workers: E2E_WORKERS,
    },
  ],
});
