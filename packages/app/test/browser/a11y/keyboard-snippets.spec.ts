import { expect } from '@playwright/test';

import { openApp, test, type MockApp } from '../_harness';
import { expectFocusRing, palette, tabTo } from './keyboard';
import { openSqlite } from './screens';

test.describe.configure({ timeout: 150_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

// WP 5.13 (SNIP-1, PARAM-5): find and insert a snippet with the keyboard alone, move between its tab stops, and leave
// the panel with Escape.

const LIBRARY = [
  {
    id: 'kbd-1',
    name: 'Count rows',
    prefix: 'count',
    description: 'How many rows match',
    body: 'SELECT count(*) FROM ${1:table} WHERE ${2:condition};',
    connectionId: null,
  },
  {
    id: 'kbd-2',
    name: 'Select all',
    prefix: 'selall',
    description: '',
    body: 'SELECT * FROM ${1:table} LIMIT ${2:100};',
    connectionId: null,
  },
];

test('keyboard only: show snippets, search, insert, fill the stops, leave', async ({ page }) => {
  await openApp(page, app, { settings: { 'snippets.library': LIBRARY } });
  await openSqlite(page);
  await palette(page, 'New query tab');
  await tabTo(page, 'query.editor');
  const editor = page.locator('[data-testid="query.editor"] .cm-content');
  await expect(editor).toBeFocused();

  await palette(page, 'Show snippets');
  await expect(page.getByTestId('snippets.panel.search')).toBeFocused();
  await page.keyboard.type('count');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('snippets.item.kbd-1')).toBeFocused();
  await expectFocusRing(page);
  await page.keyboard.press('Enter');
  await expect(editor).toBeFocused();
  await page.keyboard.type('orders');
  await page.keyboard.press('Tab');
  await page.keyboard.type('total > 10');
  await expect(editor).toContainText('SELECT count(*) FROM orders WHERE total > 10;');

  // Escape in the panel gives the focus back to the editor.
  await palette(page, 'Show snippets');
  await expect(page.getByTestId('snippets.panel.search')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(editor).toBeFocused();
});
