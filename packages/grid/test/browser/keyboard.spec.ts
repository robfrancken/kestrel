/// <reference types="node" />
import { fileURLToPath } from 'node:url';

import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

// WP 1.9 acceptance criterion 8 (keyboard-only use) and criterion 4 in a real browser: the demo is operated with
// the keyboard alone — focus the grid, navigate, jump, select, open the context menu and copy. The demo shows
// the last event the grid emitted.

let server: ViteDevServer;
let baseUrl: string;

test.beforeAll(async () => {
  server = await createServer({
    configFile: fileURLToPath(new URL('../../vite.config.ts', import.meta.url)),
    server: { port: 0 },
    logLevel: 'error',
  });
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (!url) throw new Error('The demo dev server did not report a URL.');
  baseUrl = url;
});

test.afterAll(async () => {
  await server.close();
});

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

async function open(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${baseUrl}?rows=1000000&latency=0&rowNumbers=1`);
  await expect(page.locator('[data-pane="scroll"] [data-row="0"] [role="gridcell"]').first()).toBeVisible();
}

const lastEvent = (page: Page) => page.getByTestId('demo.lastEvent');

/** The cell aria-activedescendant names, or null while there is none (the grid may still be scrolling to it). */
async function activeCell(page: Page): Promise<{ row: string | null; column: string | null } | null> {
  const id = await page.getByRole('grid').getAttribute('aria-activedescendant');
  if (!id) return null;
  const cell = page.locator(`[id="${id}"]`);
  if (!(await cell.isVisible())) return null;
  return {
    row: await cell.locator('xpath=ancestor::*[@data-row][1]').getAttribute('data-row'),
    column: await cell.getAttribute('data-column'),
  };
}

test('the grid is operated by keyboard alone', async ({ page }) => {
  await open(page);
  // Tab from the page into the grid: the demo's controls come first.
  const grid = page.getByRole('grid');
  for (let i = 0; i < 20 && !(await grid.evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press('Tab');
  await expect(grid).toBeFocused();
  // Before any cell is active the grid's own ring shows, drawn by its root over the sticky header and row numbers,
  // which painted over a ring inside the scrolling viewport (the keyboard hunt of 2026-11-18); a cell's ring then
  // takes over.
  const ring = () =>
    page.getByTestId('grid.root').evaluate((root) => {
      const after = getComputedStyle(root, '::after');
      const header = root.querySelector('[data-part="header"]');
      return {
        shown: after.content !== 'none',
        width: after.borderTopWidth,
        above: Number(after.zIndex) > Number(header ? getComputedStyle(header).zIndex : 0),
      };
    });
  expect(await ring()).toEqual({ shown: true, width: '2px', above: true });

  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await ring()).shown).toBe(false);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => activeCell(page)).toEqual({ row: '1', column: 'name' });

  // Jump to the last row and back: the active cell is rendered and named each time.
  await page.keyboard.press(`${MOD}+ArrowDown`);
  await expect.poll(async () => (await activeCell(page))?.row).toBe('999999');
  await page.keyboard.press(`${MOD}+ArrowRight`);
  await expect.poll(async () => (await activeCell(page))?.column).toBe('document');
  await page.keyboard.press(`${MOD}+Home`);
  await expect.poll(() => activeCell(page)).toEqual({ row: '0', column: 'id' });
  await page.keyboard.press('PageDown');
  await expect.poll(async () => Number((await activeCell(page))?.row)).toBeGreaterThan(10);
  await page.keyboard.press('Home');
  await expect(grid).toBeFocused();

  // Select a block and copy it.
  await page.keyboard.press(`${MOD}+Home`);
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press(`${MOD}+c`);
  await expect(lastEvent(page)).toHaveText(
    'copy {"ranges":[{"rowStart":0,"rowEnd":2,"colStart":0,"colEnd":2}],"format":"tsv","includeHeaders":false}',
  );

  // Open the context menu from the keyboard and copy with headers.
  await page.keyboard.press('Shift+F10');
  const menu = page.getByTestId('grid.menu');
  await expect(menu).toBeVisible();
  const withHeaders = menu.locator('[data-id="grid.copyWithHeaders"]');
  for (let i = 0; i < 10 && !(await withHeaders.evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(menu).toBeHidden();
  await expect(lastEvent(page)).toContainText('"includeHeaders":true');
  // Closing the menu hands focus back to the grid.
  await expect(grid).toBeFocused();

  // Escape on the menu also returns focus to the grid; Escape then collapses the selection.
  await page.keyboard.press('Shift+F10');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(grid).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(lastEvent(page)).toHaveText(
    'selection-change {"ranges":[{"rowStart":0,"rowEnd":1,"colStart":0,"colEnd":1}],"active":{"row":0,"column":"id"}}',
  );

  // Space opens the row detail.
  await page.keyboard.press(' ');
  await expect(lastEvent(page)).toHaveText('open-cell {"row":0,"column":"id"}');
});

test('Mod+A selects every row and column', async ({ page }) => {
  await open(page);
  await page.getByRole('grid').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press(`${MOD}+a`);
  await expect(lastEvent(page)).toContainText('"rowEnd":1000000');
});
