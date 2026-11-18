import { expect } from '@playwright/test';

import { openApp, test, type MockApp } from '../_harness';
import { activate, expectFocusRing, isFocused, openByKeyboard, palette, tabTo } from './keyboard';

test.describe.configure({ timeout: 150_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

// WP 5.10 Task 7.5 (ACT-5): the Server activity tab with the keyboard alone. Into the treegrid, down to the blocked
// session, ← to its blocker, Enter into the details and Escape back, ⌘. to the stop-query question and on to the
// cancel confirmation, Escape out, the focus back on the row.

test('keyboard only: walk the blocking chain, the details, and a cancel confirmation', async ({ page }) => {
  await openApp(page, app);
  await openByKeyboard(page, 'prod-eu');
  await palette(page, 'Server activity');
  const tree = page.getByTestId('serverActivity.sessions.tree');
  await expect(tree.locator('[data-process-id="4102"]')).toBeVisible();

  await tabTo(page, 'serverActivity.sessions.tree', { max: 120 });
  await expectFocusRing(page);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(tree).toHaveAttribute('aria-activedescendant', /4102$/);
  await expect(page.getByTestId('serverActivity.detail.query')).toContainText("SET status = 'shipped'");
  await page.keyboard.press('ArrowLeft');
  await expect(tree).toHaveAttribute('aria-activedescendant', /4101$/);

  await page.keyboard.press('Enter');
  expect(await isFocused(page, 'serverActivity.detail')).toBe(true);
  await expectFocusRing(page);
  await page.keyboard.press('Escape');
  expect(await isFocused(page, 'serverActivity.sessions.tree')).toBe(true);

  // Stopping another account's statement asks first, naming it; then the core's gate asks through the safety dialog.
  await page.keyboard.press('ControlOrMeta+.');
  await expect(page.getByTestId('shell.dialog.confirm')).toHaveText('Stop query');
  await activate(page, 'shell.dialog.confirm');
  await expect(page.getByTestId('safety.confirm.dialog')).toBeVisible();
  await expect(page.getByTestId('safety.confirm.confirm')).toHaveText("Stop this session's query");
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('safety.confirm.dialog')).toBeHidden();
  await expect.poll(() => isFocused(page, 'serverActivity.sessions.tree')).toBe(true);
});
