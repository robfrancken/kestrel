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

// WP 3.6 Task 2, data (DATA-*): browse, filter, edit a cell, review and commit, with the keyboard alone.

test('keyboard only: filter a table, edit a cell, review and commit', async ({ page }) => {
  await openApp(page, app);
  await openByKeyboard(page, 'local.sqlite');
  await openTableByKeyboard(page, 'customers');

  await activate(page, 'tableBrowser.toolbar.filters');
  await activate(page, 'tableBrowser.filters.add');
  const value = page.locator('[data-testid^="tableBrowser.filters.value."]').first();
  await expect(value).toBeVisible();
  const valueId = (await value.getAttribute('data-testid')) ?? '';
  await tabTo(page, valueId);
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tableBrowser.status.sql')).toContainText('WHERE');

  // Into the grid: arrows move, Enter edits, Enter saves.
  await tabTo(page, 'tableBrowser.grid');
  await expectFocusRing(page);
  // The first arrow selects the first cell; the second moves to the next column (a text column).
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expectFocusRing(page);
  await page.keyboard.press('Enter');
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('Keyboard');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tableBrowser.toolbar.pending')).toBeVisible();
  await activate(page, 'tableBrowser.toolbar.review', 'Enter');
  await expect(page.getByTestId('edits.review')).toBeVisible();
  await activate(page, 'edits.review.commit');
  await expect(page.getByTestId('edits.review')).toBeHidden();
  await expect(page.getByTestId('tableBrowser.toolbar.pending')).toBeHidden();
});
