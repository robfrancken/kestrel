import { expect } from '@playwright/test';

import { openApp, test, type MockApp } from '../_harness';
import { openByKeyboard, palette, tabTo } from './keyboard';

test.describe.configure({ timeout: 150_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

// WP 5.13 PR 5 (PARAM-5): the values dialog with the keyboard alone. Focus starts on the first empty value; Tab goes
// value → type → NULL; Space sets NULL; Mod+Enter runs from anywhere; Escape cancels and gives the editor its focus.

test('keyboard only: fill the values, set one NULL, run; then cancel back to the editor', async ({
  page,
}) => {
  await openApp(page, app);
  await openByKeyboard(page, 'local.sqlite');
  await palette(page, 'New query tab');
  await tabTo(page, 'query.editor');
  await page.keyboard.type('SELECT :a AS a, :b AS b');
  await page.keyboard.press('ControlOrMeta+Enter');

  await expect(page.getByTestId('query.params.value.a')).toBeFocused();
  await page.keyboard.type('1');
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('query.params.type.a')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('query.params.null.a')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('query.params.value.b')).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('query.params.null.b')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('query.params.value.b')).toBeDisabled();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByTestId('query.params.dialog')).toBeHidden();
  await expect(page.getByTestId('query.results.tab.messages')).toBeVisible({ timeout: 20_000 });

  await tabTo(page, 'query.editor');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByTestId('query.params.dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('query.params.dialog')).toBeHidden();
  await expect(page.locator('[data-testid="query.editor"] .cm-content')).toBeFocused();
});
