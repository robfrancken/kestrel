import { expect, test } from '@playwright/test';

import { openApp, startMockApp, type MockApp } from '../_harness';
import { activate, expectFocusRing, openByKeyboard, openTableByKeyboard, palette, tabTo } from './keyboard';

test.describe.configure({ timeout: 150_000 });

let app: MockApp;
test.beforeAll(async () => {
  app = await startMockApp();
});
test.afterAll(async () => {
  await app.close();
});

// WP 3.6 Task 2, transfer (XFER-*): export a table and follow the job, with the keyboard alone.

test('keyboard only: export a table to CSV and open the jobs panel', async ({ page }) => {
  await openApp(page, app);
  await openByKeyboard(page, 'local.sqlite');
  await openTableByKeyboard(page, 'customers');
  await activate(page, 'tableBrowser.toolbar.contribution.transfer.export');
  await expect(page.getByTestId('transfer.export.dialog')).toBeVisible();
  await tabTo(page, 'transfer.export.path');
  await page.keyboard.type('/tmp/customers.csv');
  await activate(page, 'transfer.export.start');
  await expect(page.getByTestId('transfer.export.dialog')).toBeHidden();
  await activate(page, 'transfer.jobs.status');
  await expect(page.getByTestId('transfer.jobs.panel')).toBeVisible();
});
