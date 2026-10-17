import { expect, test } from '@playwright/test';

import { openApp, startMockApp, type MockApp } from '../_harness';
import { expectFocusRing, palette, tabTo } from './keyboard';

test.describe.configure({ timeout: 150_000 });

let app: MockApp;
test.beforeAll(async () => {
  app = await startMockApp();
});
test.afterAll(async () => {
  await app.close();
});

// WP 3.6 Task 2, app (APP-*): the palette, settings and the keymap, with the keyboard alone.

test('keyboard only: palette, settings sections, a setting and the keymap', async ({ page }) => {
  await openApp(page, app);
  await page.keyboard.press('ControlOrMeta+Comma');
  await expect(page.getByTestId('settings.view')).toBeVisible();
  await tabTo(page, 'settings.sections.general');
  await expectFocusRing(page);
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('settings.sections.appearance')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('settings.sections.editor')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('settings.section.editor')).toBeVisible();
  await tabTo(page, 'settings.sections.keymap', { back: true });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('settings.keymap')).toBeVisible();
  await tabTo(page, 'settings.keymap.search');
  await page.keyboard.type('palette');
  await page.keyboard.press('Escape');

  await palette(page, 'Toggle light and dark theme');
  await expect(page.locator('html')).toHaveClass(/dark/);
});
