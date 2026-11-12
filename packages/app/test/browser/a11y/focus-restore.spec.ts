import { expect, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from '../_harness';
import {
  activate,
  activateMenuItem,
  isFocused,
  openByKeyboard,
  openTableByKeyboard,
  tabTo,
} from './keyboard';

test.describe.configure({ timeout: 150_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

// WP 3.6 Task 2 (Review Focus 2): after a dialog, menu or popover closes, focus is back on the control that opened
// it. Each is opened and closed from the keyboard.

const focused = (page: Page, testId: string) => expect.poll(() => isFocused(page, testId)).toBe(true);

test('dialogs and the palette give focus back on the welcome view', async ({ page }) => {
  await openApp(page, app);
  // The connection form.
  await activate(page, 'connections.welcome.new');
  await expect(page.getByTestId('connections.form')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('connections.form')).toBeHidden();
  await focused(page, 'connections.welcome.new');

  // The palette and settings, opened by shortcut from the search box.
  await tabTo(page, 'connections.welcome.search');
  await page.keyboard.press('ControlOrMeta+K');
  await expect(page.getByTestId('shell.palette.input')).toBeFocused();
  await page.keyboard.press('Escape');
  await focused(page, 'connections.welcome.search');
  await page.keyboard.press('ControlOrMeta+Comma');
  await expect(page.getByTestId('settings.view')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings.view')).toBeHidden();
  await focused(page, 'connections.welcome.search');
});

test('dialogs, menus and Open Anything give focus back in a workspace', async ({ page }) => {
  await openApp(page, app);
  await openByKeyboard(page, 'local.sqlite');

  // The tree's context menu.
  await tabTo(page, 'explorer.tree');
  // Select the first table: Home is the Tables group, the next row is a table.
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Shift+F10');
  await expect(page.locator('[data-testid^="explorer.menu.item."]').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await focused(page, 'explorer.tree');

  // Open Anything from the tree.
  await page.keyboard.press('ControlOrMeta+P');
  await expect(page.getByTestId('openAnything.input')).toBeFocused();
  await page.keyboard.press('Escape');
  await focused(page, 'explorer.tree');

  await openTableByKeyboard(page, 'customers');
  // The export dialog from the table header's ··· menu (UI-4b): the focus goes back to the menu's button.
  await activateMenuItem(
    page,
    'tableBrowser.header.more',
    'tableBrowser.toolbar.contribution.transfer.export',
  );
  await expect(page.getByTestId('transfer.export.dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('transfer.export.dialog')).toBeHidden();
  await focused(page, 'tableBrowser.header.more');

  // The filter SQL dialog.
  await activate(page, 'tableBrowser.toolbar.filters');
  await activate(page, 'tableBrowser.filters.showSql');
  await expect(page.getByTestId('tableBrowser.filters.sqlPreview')).toBeVisible();
  await page.keyboard.press('Escape');
  await focused(page, 'tableBrowser.filters.showSql');

  // A grid column menu.
  await activate(page, 'grid.header.menu');
  await expect(page.getByTestId('grid.columnMenu.hide')).toBeVisible();
  await page.keyboard.press('Escape');
  await focused(page, 'grid.header.menu');

  // The tab's context menu.
  const tab = page.locator('[data-testid^="shell.tab."][role="tab"][aria-selected="true"]');
  const tabId = (await tab.getAttribute('data-testid')) ?? '';
  await tabTo(page, tabId, { back: true, max: 200 });
  await page.keyboard.press('Shift+F10');
  await expect(page.getByTestId(`${tabId}.menu.close`)).toBeVisible();
  await page.keyboard.press('Escape');
  await focused(page, tabId);
});
