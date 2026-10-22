import { expect, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from '../_harness';
import { expectFocusRing, isFocused, openByKeyboard, openTableByKeyboard, palette, tabTo } from './keyboard';

test.describe.configure({ timeout: 150_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

// WP 5.14 (split panes, PANE-1, PANE-4, PANE-5) with the keyboard alone: split, focus each pane, resize from the
// handle, move a tab from its menu, split down and close a pane, the live region saying what each step did.

const said = (page: Page) => page.getByTestId('shell.split.announcer');
const panes = (page: Page) => page.locator('[data-testid^="shell.pane."][data-pane-id]');

test('keyboard only: split, focus, resize, move a tab, split down and close a pane', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 860 });
  await openApp(page, app);
  await openByKeyboard(page, 'local.sqlite');
  await openTableByKeyboard(page, 'customers');
  await palette(page, 'New query tab');
  await expect(page.locator('[data-testid="query.editor"] .cm-content')).toBeVisible();

  await page.keyboard.press('ControlOrMeta+\\');
  await expect(said(page)).toHaveText('Split. Pane 2 of 2.');
  await expect(panes(page)).toHaveCount(2);
  expect(await isFocused(page, 'shell.pane.2')).toBe(true);

  await page.keyboard.press('ControlOrMeta+1');
  await expect(said(page)).toHaveText('Pane 1 of 2: customers');
  await expect.poll(() => isFocused(page, 'shell.pane.1')).toBe(true);

  // The handle between the panes is a tab stop; the arrows resize.
  await tabTo(page, 'shell.split.handle.2');
  await expectFocusRing(page);
  const width = async () => (await page.getByTestId('shell.pane.1').boundingBox())?.width ?? 0;
  const before = await width();
  await page.keyboard.press('ArrowRight');
  await expect.poll(width).toBeGreaterThan(before + 20);

  await page.keyboard.press('ControlOrMeta+2');
  await expect(said(page)).toContainText('Pane 2 of 2');
  await expect.poll(() => isFocused(page, 'shell.pane.2')).toBe(true);

  // Move the query back from its tab menu (Shift+F10): pane 2 closes.
  await tabTo(page, 'shell.tabs', { back: true });
  const tabId = await page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? '');
  expect(tabId).toMatch(/^shell\.tab\./);
  await page.keyboard.press('Shift+F10');
  for (let i = 0; i < 15 && !(await isFocused(page, `${tabId}.menu.moveNext`)); i++)
    await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(said(page)).toContainText('to pane 1.');
  await expect(panes(page)).toHaveCount(1);

  await palette(page, 'Split down');
  await expect(said(page)).toHaveText('Split. Pane 2 of 2.');
  await palette(page, 'Close pane');
  await expect(said(page)).toHaveText('Pane closed. Its tabs moved to pane 1.');
  await expect(panes(page)).toHaveCount(1);
});
