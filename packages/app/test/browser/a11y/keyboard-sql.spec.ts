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

// WP 3.6 Task 2, SQL (SQL-*): write, run, read results and messages, save the query, with the keyboard alone.

test('keyboard only: run a query, switch result tabs, save it', async ({ page }) => {
  await openApp(page, app);
  await openByKeyboard(page, 'local.sqlite');
  await palette(page, 'New query tab');
  await tabTo(page, 'query.editor');
  await page.keyboard.type('SELECT * FROM customers;\nSELECT 1 AS one;');
  await page.keyboard.press('ControlOrMeta+Shift+Enter');
  await expect(page.locator('[data-testid^="query.results.tab."]')).toHaveCount(3, { timeout: 20_000 });

  // The result tabs are one Tab stop; arrows move between them.
  const tabs = page.locator('[data-testid="query.resultsArea"] [role="tab"]');
  const first = (await tabs.first().getAttribute('data-testid')) ?? '';
  await tabTo(page, first);
  await expectFocusRing(page);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('query.results.tab.messages')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('query.messages')).toBeVisible();

  await page.keyboard.press('ControlOrMeta+S');
  await expect(page.getByTestId('saved-queries.save')).toBeVisible();
  await tabTo(page, 'saved-queries.save.name');
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('Keyboard query');
  await activate(page, 'saved-queries.save.confirm');
  await expect(page.getByTestId('saved-queries.save')).toBeHidden();
});
