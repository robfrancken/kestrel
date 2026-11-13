import { expect } from '@playwright/test';

import { openApp, test, type MockApp } from '../_harness';
import { activate, openByKeyboard, openTableByKeyboard, tabTo } from './keyboard';

test.describe.configure({ timeout: 150_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

// WP 3.6 Task 2, structure (STRUCT-*): add a column, review its SQL and apply it, with the keyboard alone.

test('keyboard only: add a column from the structure editor and apply it', async ({ page }) => {
  await openApp(page, app);
  await openByKeyboard(page, 'local.sqlite');
  await openTableByKeyboard(page, 'customers');
  // The Data / Structure switch is one tab stop (roving focus): Tab to Data, then the arrow key to Structure.
  await tabTo(page, 'tableBrowser.header.view.data');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('tableBrowser.header.view.structure')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('structure.loaded')).toHaveAttribute('data-ref', 'customers');
  await activate(page, 'structure.edit');
  await tabTo(page, 'structure.columns.add', { max: 250 });
  await page.keyboard.press('Enter');
  await tabTo(page, 'structure.column.new1.name', { back: true });
  await page.keyboard.type('nickname');
  await tabTo(page, 'structure.column.new1.type.base');
  await page.keyboard.type('text');
  await activate(page, 'structure.toolbar.review');
  await expect(page.getByTestId('structure.review.statements')).toContainText('nickname');
  await activate(page, 'structure.review.apply');
  await expect(page.getByTestId('structure.review')).toBeHidden();
  await expect(page.getByTestId('structure.column.nickname')).toBeVisible();
});
