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

// WP 3.6 Task 2, navigation (NAV-*): from the tree to a table's data and its DDL, with the keyboard alone.

test('keyboard only: walk the object tree, open a table, show its DDL', async ({ page }) => {
  await openApp(page, app);
  await openByKeyboard(page, 'prod-eu');
  await expect(page.getByTestId('explorer.node.table.public.orders')).toBeVisible();
  await tabTo(page, 'explorer.tree');
  await expectFocusRing(page);
  await page.keyboard.press('Home');
  await page.keyboard.press('End');
  await page.keyboard.press('Home');
  // Filter with the keyboard, then go back to the tree and open the match.
  await tabTo(page, 'explorer.filter', { back: true });
  await page.keyboard.type('orders');
  await expect(page.getByTestId('explorer.node.table.public.order_items')).toBeVisible();
  await tabTo(page, 'explorer.tree');
  await page.keyboard.press('Home');
  for (let i = 0; i < 10; i++) {
    const selected = page.getByTestId('explorer.node.table.public.orders');
    if ((await selected.getAttribute('aria-selected')) === 'true') break;
    await page.keyboard.press('ArrowDown');
  }
  await expect(page.getByTestId('explorer.node.table.public.orders')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tableBrowser.tab')).toBeVisible({ timeout: 20_000 });

  await tabTo(page, 'explorer.tree', { back: true });
  await page.keyboard.press('Shift+F10');
  const showDdl = page.getByTestId('explorer.menu.item.explorer.showDdl');
  await expect(showDdl).toBeVisible();
  for (let i = 0; i < 20 && !(await showDdl.evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('explorer.ddl.editor')).toContainText('CREATE TABLE', { timeout: 20_000 });
});
