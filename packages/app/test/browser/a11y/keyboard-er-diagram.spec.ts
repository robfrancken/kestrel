import { expect } from '@playwright/test';

import { openApp, test, type MockApp } from '../_harness';
import { activate, expectFocusRing, openByKeyboard, palette, tabTo } from './keyboard';

test.describe.configure({ timeout: 150_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

// WP 5.8 (ERD-4): the diagram with the keyboard alone, the focus visible at each step. Find a table, move between
// tables, follow its keys, move it, show its related tables and back, export the view, and open a table's data.

test('keyboard only: find a table, move, follow keys, move it, related tables, open its data', async ({
  page,
}) => {
  await openApp(page, app);
  await openByKeyboard(page, 'prod-eu');
  await palette(page, 'Show ER diagram');
  await expect(page.getByTestId('erDiagram.root')).toHaveAttribute('data-status', 'ready');

  await page.keyboard.press('ControlOrMeta+F');
  await expect(page.getByTestId('erDiagram.list.search')).toBeFocused();
  await page.keyboard.type('order_items');
  await expect(page.getByTestId('erDiagram.list.item.order_items')).toBeVisible();
  await page.keyboard.press('Enter');
  const canvas = page.getByTestId('erDiagram.canvas');
  await expect(canvas).toBeFocused();
  await expectFocusRing(page);
  await expect(page.getByTestId('erDiagram.details.name')).toHaveText('order_items');

  // Alt+→ follows its first key, and says so.
  await page.keyboard.press('Alt+ArrowRight');
  await expect(page.getByTestId('erDiagram.announce')).toContainText('order_items references');
  const followed = await canvas.getAttribute('aria-activedescendant');
  expect(followed).toBeTruthy();

  // Arrows move between tables: from the first, at least one way leads somewhere (which depends on the layout).
  await page.keyboard.press('Home');
  const first = await canvas.getAttribute('aria-activedescendant');
  let moved = false;
  for (const arrow of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp']) {
    await page.keyboard.press(arrow);
    if ((await canvas.getAttribute('aria-activedescendant')) !== first) {
      moved = true;
      break;
    }
  }
  expect(moved).toBe(true);

  // Shift+→ moves the table, and says so.
  await page.keyboard.press('Shift+ArrowRight');
  await expect(page.getByTestId('erDiagram.announce')).toContainText('Moved');

  // R shows its related tables; Escape goes back.
  await page.keyboard.press('r');
  await expect(page.getByTestId('erDiagram.toolbar.breadcrumb')).toContainText('Related to');
  await expect(page.getByTestId('erDiagram.root')).toHaveAttribute('data-status', 'ready');
  await canvas.focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('erDiagram.toolbar.breadcrumb')).not.toContainText('Related to');
  await expect(page.getByTestId('erDiagram.root')).toHaveAttribute('data-status', 'ready');

  // Export ▾ opens with the keyboard; its first item exports the view, through the browser's path prompt.
  await activate(page, 'erDiagram.toolbar.export');
  await expect(page.getByTestId('erDiagram.export.svgView')).toBeFocused();
  await page.keyboard.press('Enter');
  const path = page.getByTestId('shell.dialog.input');
  await expect(path).toBeVisible();
  // The prompt puts the focus on its Cancel button; Tab reaches the path.
  await tabTo(page, 'shell.dialog.input');
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('/home/me/view.svg');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Exported the diagram to /home/me/view.svg')).toBeVisible();

  // Enter opens the focused table's data.
  await tabTo(page, 'erDiagram.canvas');
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tableBrowser.tab')).toBeVisible();
});
