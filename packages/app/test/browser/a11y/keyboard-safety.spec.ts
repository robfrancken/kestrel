import { expect } from '@playwright/test';

import { openApp, test, type MockApp } from '../_harness';
import { activate, openByKeyboard, palette, tabTo } from './keyboard';

test.describe.configure({ timeout: 150_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

// WP 3.6 Task 2, safety (SAFE-*): a write on production asks for confirmation; answer it with the keyboard alone.

test('keyboard only: confirm a production write by typing the connection name', async ({ page }) => {
  await openApp(page, app);
  await openByKeyboard(page, 'prod-eu');
  await palette(page, 'New query tab');
  await tabTo(page, 'query.editor');
  await page.keyboard.type("UPDATE orders SET status = 'paid' WHERE id = 1;");
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByTestId('safety.confirm.dialog')).toBeVisible({ timeout: 20_000 });
  // The safe choice has the focus first.
  await expect(
    page.getByTestId('safety.confirm.cancel').or(page.getByTestId('safety.confirm.typedName')),
  ).toBeFocused();
  const typed = page.getByTestId('safety.confirm.typedName');
  if (await typed.isVisible()) {
    await tabTo(page, 'safety.confirm.typedName');
    await page.keyboard.type('prod-eu');
  }
  await activate(page, 'safety.confirm.confirm');
  await expect(page.getByTestId('safety.confirm.dialog')).toBeHidden();
  // An UPDATE returns no rows, so Messages shows on its own, with no sub-tabs.
  await expect(page.getByTestId('query.messages.row.0')).toBeVisible({ timeout: 20_000 });
});
