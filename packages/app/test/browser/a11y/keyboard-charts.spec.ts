import { expect } from '@playwright/test';

import { openApp, runFromPalette, test, type MockApp } from '../_harness';
import { openSqlite, runQuery } from './screens';

// CHART-4 (WP 5.15 plan §2.6): the chart without a pointer. Open it from the palette, change its type, x axis and
// aggregation with the keyboard, move the cursor through its points with the live region following, and read its
// data as a table.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

test('the chart, from the keyboard alone', async ({ page }) => {
  await openApp(page, app);
  await openSqlite(page);
  await runQuery(page, 'SELECT * FROM orders');
  await runFromPalette(page, 'Chart the result');
  await expect(page.getByTestId('charts.view')).toHaveAttribute('data-status', 'ready', { timeout: 20_000 });

  // The x axis and the aggregation are native selects; the type is a toggle group.
  await page.getByTestId('charts.config.x').focus();
  await page.getByTestId('charts.config.x').selectOption('status');
  await page.getByTestId('charts.config.aggregate').focus();
  await page.getByTestId('charts.config.aggregate').selectOption('sum');
  await page.getByTestId('charts.config.type.line').focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('charts.plot')).toHaveAttribute('data-type', 'bar');

  // The plot: one tab stop, a cursor along x, announced.
  await page.getByTestId('charts.plot').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('charts.plot.tooltip')).toBeVisible();
  await expect(page.getByTestId('charts.plot.announce')).toHaveText(/: sum of total /);
  await page.keyboard.press('End');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('charts.plot.tooltip')).toHaveCount(0);

  // The data, as a table.
  await page.getByTestId('charts.toolbar.mode.data').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('charts.table')).toBeVisible();
  await expect(page.getByTestId('charts.table.row.0')).toBeVisible();
});
