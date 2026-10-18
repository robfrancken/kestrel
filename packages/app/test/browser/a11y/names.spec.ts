import { expect, test, type Page } from '@playwright/test';

import { openApp, startMockApp, type MockApp } from '../_harness';
import { openByKeyboard } from './keyboard';

// 1.0 audit SR-1, SR-2 and A11Y-14, checked on the accessibility tree: tree items and column headers are named by
// their labels, never by the buttons inside them, and at 200% zoom the table status line truncates its "Rows" label.

test.describe.configure({ timeout: 150_000 });

let app: MockApp;
test.beforeAll(async () => {
  app = await startMockApp();
});
test.afterAll(async () => {
  await app.close();
});

const PROD_EU = '0191f0a0-0000-7000-8000-000000000001';
const SHOP = '0191f0a0-0000-7000-8000-00000000a001';

/** Opens a table from Open Anything, by keyboard; the first grid of a run can take a while to load. */
async function openTable(page: Page, name: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+P');
  await expect(page.getByTestId('openAnything.input')).toBeFocused();
  await page.keyboard.type(name);
  await expect(page.locator('[data-testid^="openAnything.item."]').first()).toContainText(name);
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-row="0"] [role="gridcell"]').first()).toBeVisible({ timeout: 30_000 });
}

const CONTROLS = /Actions|Collapse group|Expand group|Filter|Column menu|Resize/;

test('SR-1: connection tree items are named by their labels only', async ({ page }) => {
  await openApp(page, app);
  const connection = page.getByTestId(`connections.tree.row.${PROD_EU}`);
  await expect(connection).toHaveAccessibleName(/^prod-eu Production shop_ro@db-eu-private\.internal/);
  await expect(connection).not.toHaveAccessibleName(CONTROLS);
  const group = page.getByTestId(`connections.tree.row.${SHOP}`);
  await expect(group).toHaveAccessibleName('Shop');
  // The same names reach the tree as a screen reader walks it.
  await expect(page.getByRole('treeitem', { name: 'Shop', exact: true })).toHaveCount(1);
});

test('SR-2: grid column headers are named by column name and type only', async ({ page }) => {
  await openApp(page, app);
  await openByKeyboard(page, 'local.sqlite');
  await openTable(page, 'customers');
  const headers = page.getByRole('columnheader');
  await expect(headers.first()).toBeVisible();
  const count = await headers.count();
  expect(count).toBeGreaterThan(1);
  for (let i = 0; i < count; i++) {
    const header = headers.nth(i);
    const name = (await header.locator('[data-part="name"]').textContent()) ?? '';
    const type = (await header.locator('[data-part="type"]').textContent()) ?? '';
    await expect(header).toHaveAccessibleName(`${name} ${type}`.trim());
    await expect(header).not.toHaveAccessibleName(CONTROLS);
  }
});

test('A11Y-14: at 200% zoom the status line truncates "Rows" with an ellipsis', async ({ page }) => {
  // 200% browser zoom halves the CSS viewport.
  await page.setViewportSize({ width: 640, height: 400 });
  await openApp(page, app);
  await openByKeyboard(page, 'local.sqlite');
  await openTable(page, 'customers');
  const range = page.getByTestId('tableBrowser.status.range');
  await expect(range).toHaveText(/^Rows /);
  const layout = await range.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const status = el.closest('[data-testid="tableBrowser.status"]')!.getBoundingClientRect();
    return {
      ellipsis: getComputedStyle(el).textOverflow === 'ellipsis',
      left: box.left >= status.left - 1,
      right: box.right <= status.right + 1,
    };
  });
  // The label sits inside the status line (never cut by it) and shortens with an ellipsis when space runs out.
  expect(layout).toEqual({ ellipsis: true, left: true, right: true });
});
