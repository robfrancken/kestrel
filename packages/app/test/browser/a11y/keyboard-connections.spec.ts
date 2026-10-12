import { expect, test } from '@playwright/test';

import { openApp, startMockApp, type MockApp } from '../_harness';
import { activate, expectFocusRing, tabTo } from './keyboard';

// WP 3.6 Task 2, connections (CONN-*): create a SQLite connection and open it, with the keyboard alone.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(async () => {
  app = await startMockApp();
});
test.afterAll(async () => {
  await app.close();
});

test('keyboard only: create a connection from the welcome view, then open it', async ({ page }) => {
  await openApp(page, app);
  await activate(page, 'connections.welcome.new');
  await expect(page.getByTestId('connections.form')).toBeVisible();

  // The engine picker is a radio group: Tab into it, then arrows move between engines.
  await tabTo(page, 'connections.form.name');
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('kb-local');
  const sqlite = page.getByTestId('connections.form.engine.sqlite');
  await page.keyboard.press('Shift+Tab');
  for (let i = 0; i < 8 && !(await sqlite.evaluate((el) => el === document.activeElement)); i++) {
    if ((await page.evaluate(() => document.activeElement?.getAttribute('role'))) === 'radio')
      await page.keyboard.press('ArrowRight');
    else await page.keyboard.press('Shift+Tab');
  }
  await expect(sqlite).toBeFocused();
  await expectFocusRing(page);

  await tabTo(page, 'connections.form.field.file');
  await page.keyboard.type('/tmp/kb-local.sqlite');
  await activate(page, 'connections.form.save');
  await expect(page.getByTestId('connections.form')).toBeHidden();
  // Focus goes back to the button that opened the form.
  await expect(page.getByTestId('connections.welcome.new')).toBeFocused();

  // Open it from Open Anything.
  await page.keyboard.press('ControlOrMeta+P');
  await expect(page.getByTestId('openAnything.input')).toBeFocused();
  await page.keyboard.type('kb-local');
  await expect(page.locator('[data-testid^="openAnything.item.connection."]').first()).toContainText(
    'kb-local',
  );
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('explorer.header.name')).toHaveText('kb-local', { timeout: 20_000 });
});
