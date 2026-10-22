import { expect, type Page } from '@playwright/test';

import { leaveHome, openApp, test, type MockApp } from './_harness';
import { openSqlite, runQuery } from './a11y/screens';

// WP 5.15 in a real browser on the mock core (CHART-3, CHART-5): chart the orders, switch to bars by status with a sum
// and to a pie, filter the grid and see the chart follow, run again and reload with the chart kept, show a hostile
// label as text, and every chart type in light and dark (screenshots in test-results/).

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

/** Opens the Chart sub-tab from the shown result's toolbar and waits for the chart. */
async function openChart(page: Page): Promise<void> {
  await page.locator('[data-testid$=".action.charts.show"]').first().click();
  await expect(page.getByTestId('query.results.tab.chart')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('charts.view')).toHaveAttribute('data-status', 'ready', { timeout: 20_000 });
}

const plot = (page: Page) => page.getByTestId('charts.plot');

test('orders: the suggested line, bars by status, a pie, the grid’s filter, a rerun and a reload', async ({ page }) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await openSqlite(page);
  await runQuery(page, 'SELECT * FROM orders');
  await openChart(page);
  await expect(plot(page)).toHaveAttribute('data-type', 'line');
  await expect(plot(page)).toHaveAttribute('aria-label', /^Line chart of total by ordered_at/);

  await page.getByTestId('charts.config.x').selectOption('status');
  await page.getByTestId('charts.config.type.bar').click();
  await page.getByTestId('charts.config.aggregate').selectOption('sum');
  await expect(plot(page)).toHaveAttribute('aria-label', /^Bar chart of sum of total by status/);
  await page.getByTestId('charts.config.type.pie').click();
  await expect(plot(page)).toHaveAttribute('data-type', 'pie');
  await expect(page.getByTestId('charts.plot.slice.0')).toBeVisible();

  // The grid's quick filter: the chart draws what the grid shows.
  const slices = await page.locator('[data-testid^="charts.plot.slice."]').count();
  await page.locator('[data-testid^="query.results.tab."]').first().click();
  await page.locator('[data-testid^="query.result."][data-testid$=".filter"]').first().fill('paid');
  await page.getByTestId('query.results.tab.chart').click();
  await expect(page.getByTestId('charts.view')).toHaveAttribute('data-status', 'ready');
  await expect.poll(() => page.locator('[data-testid^="charts.plot.slice."]').count()).toBeLessThan(slices);

  // Run again: the chart stays and draws the new result; reload: the sub-tab and its pie are back.
  await page.locator('[data-testid="query.editor"] .cm-content').click();
  await page.keyboard.press('ControlOrMeta+Shift+Enter');
  await page.getByTestId('query.results.tab.chart').click();
  await expect(page.getByTestId('charts.view')).toHaveAttribute('data-status', 'ready', { timeout: 20_000 });
  await page.reload();
  await expect(page.getByTestId('shell.root')).toBeVisible();
  await leaveHome(page);
  await expect(page.getByTestId('query.results.tab.chart')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('query.results.tab.chart').click();
  await expect(page.getByTestId('charts.empty')).toBeVisible();
  await page.locator('[data-testid="query.editor"] .cm-content').click();
  await page.keyboard.press('ControlOrMeta+Shift+Enter');
  await page.getByTestId('query.results.tab.chart').click();
  await expect(plot(page)).toHaveAttribute('data-type', 'pie', { timeout: 20_000 });
  expect(errors).toEqual([]);
});

test('a hostile label shows as text', async ({ page }) => {
  await openApp(page, app);
  await openSqlite(page);
  await runQuery(page, "SELECT '</text><script>window.hacked = 1</script>' AS label, 1 AS n");
  await openChart(page);
  await page.getByTestId('charts.toolbar.mode.data').click();
  await expect(page.getByTestId('charts.table.row.0')).toContainText('</text><script>window.hacked = 1</script>');
  expect(await page.evaluate(() => (window as unknown as { hacked?: number }).hacked)).toBeUndefined();
  expect(await page.locator('[data-testid="charts.view"] script').count()).toBe(0);
});

test('every chart type in light and dark', async ({ page }, testInfo) => {
  await openApp(page, app);
  await openSqlite(page);
  await runQuery(page, 'SELECT * FROM orders');
  await openChart(page);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const type of ['bar', 'line', 'area', 'scatter', 'pie'] as const) {
      if (type === 'scatter') await page.getByTestId('charts.config.x').selectOption('customer_id');
      else if (type === 'pie' || type === 'bar') await page.getByTestId('charts.config.x').selectOption('status');
      else await page.getByTestId('charts.config.x').selectOption('ordered_at');
      if (type === 'bar' || type === 'pie') await page.getByTestId('charts.config.aggregate').selectOption('sum');
      else await page.getByTestId('charts.config.aggregate').selectOption('none');
      await page.getByTestId(`charts.config.type.${type}`).click();
      await expect(plot(page)).toHaveAttribute('data-type', type);
      await expect(page.getByTestId('charts.view')).toHaveAttribute('data-status', 'ready');
      await page.getByTestId('charts.view').screenshot({ path: testInfo.outputPath(`chart-${type}-${scheme}.png`) });
    }
  }
});
