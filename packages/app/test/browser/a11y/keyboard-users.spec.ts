import { expect } from '@playwright/test';

import { openApp, test, type MockApp } from '../_harness';
import { expectFocusRing, isFocused, openByKeyboard, palette, tabTo } from './keyboard';

test.describe.configure({ timeout: 150_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

// WP 5.11 PR 5: the Users & roles tab with the keyboard alone. Into the account list, End, Home and type-ahead to
// shop_app, Enter into its details and End to Privileges, Tab into the matrix and Space to stage a grant, ⌘S to the
// review and Escape out with the focus back on the matrix, then Escape back to the list.

test('keyboard only: pick an account, stage a grant in its privileges, and open the review', async ({
  page,
}) => {
  await openApp(page, app);
  await openByKeyboard(page, 'prod-eu');
  await palette(page, 'Users & roles');
  const list = page.getByTestId('users.list.list');
  await expect(list.getByTestId('users.list.row').first()).toBeVisible();

  await tabTo(page, 'users.list.list', { max: 120 });
  await expectFocusRing(page);
  await page.keyboard.press('End');
  await expect(list).toHaveAttribute('aria-activedescendant', /-option-3$/);
  await page.keyboard.press('Home');
  await expect(list).toHaveAttribute('aria-activedescendant', /-option-0$/);
  await page.keyboard.type('shop_a');
  await expect(page.getByTestId('users.detail').locator('h2')).toHaveText('shop_app');

  await page.keyboard.press('Enter');
  expect(await isFocused(page, 'users.detail.attributes')).toBe(true);
  await expectFocusRing(page);
  await page.keyboard.press('End');
  await expect(page.getByTestId('users.detail.privileges')).toHaveAttribute('aria-selected', 'true');

  await tabTo(page, 'users.matrix.grid');
  await expectFocusRing(page);
  await page.keyboard.press('Space');
  await expect(page.getByTestId('users.changes.row')).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+S');
  await expect(page.getByTestId('users.review.dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('users.review.dialog')).toBeHidden();
  await expect.poll(() => isFocused(page, 'users.matrix.grid')).toBe(true);
  await page.keyboard.press('Escape');
  await expect.poll(() => isFocused(page, 'users.list.list')).toBe(true);
});
