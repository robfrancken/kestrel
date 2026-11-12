import { expect } from '@playwright/test';

import { openApp, test, type MockApp } from '../_harness';
import {
  activate,
  activateMenuItem,
  expectFocusRing,
  openByKeyboard,
  openTableByKeyboard,
  tabTo,
} from './keyboard';

test.describe.configure({ timeout: 150_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

// WP 3.6 Task 2, transfer (XFER-*): export a table and follow the job, with the keyboard alone.

test('keyboard only: export a table to CSV and open the jobs panel', async ({ page }) => {
  // The mock's export job ends after 2 seconds, and its status item with it; the walk to the item takes about 25 Tab
  // presses, longer than that on a busy machine. The page's clock stops while the walk runs, so the job is still
  // running when Tab reaches its item, however long that takes.
  await page.clock.install();
  await openApp(page, app);
  await openByKeyboard(page, 'local.sqlite');
  await openTableByKeyboard(page, 'customers');
  await activateMenuItem(
    page,
    'tableBrowser.header.more',
    'tableBrowser.toolbar.contribution.transfer.export',
  );
  await expect(page.getByTestId('transfer.export.dialog')).toBeVisible();
  await tabTo(page, 'transfer.export.path');
  await page.keyboard.type('/tmp/customers.csv');
  await tabTo(page, 'transfer.export.start');
  await expectFocusRing(page);
  // pauseAt jumps ahead before it stops; no job runs yet, so the jump only fires timers the app has already set.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
  await page.keyboard.press('Enter');
  // Long enough for the dialog to close and return the focus, short of the job's first step (250 ms).
  await page.clock.runFor(100);
  await expect(page.getByTestId('transfer.export.dialog')).toBeHidden();
  await activate(page, 'transfer.jobs.status');
  await expect(page.getByTestId('transfer.jobs.panel')).toBeVisible();
});
