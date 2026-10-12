/// <reference types="node" />
import { fileURLToPath } from 'node:url';

import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

// WP 1.9 acceptance criterion 5 in a real browser: every editor kind in the demo's edit-state playground emits
// the right event, the playground stages it, and the overlay shows dirty cells (background and corner marker),
// inserted rows (+ in the gutter) and deleted rows (struck through). Screenshots go to test-results/grid/.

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

/** The demo's scrolling columns, in order; `id` is pinned. */
const SCROLLING = [
  'name',
  'email',
  'active',
  'score',
  'big',
  'price',
  'born',
  'alarm',
  'created_at',
  'ttl',
  'uuid',
  'status',
  'payload',
];

async function open(page: Page, query = ''): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${baseUrl}?rows=1000&latency=0&rowNumbers=1${query}`);
  await expect(page.locator('[data-pane="scroll"] [data-row="0"] [role="gridcell"]').first()).toBeVisible();
  return errors;
}

const cell = (page: Page, row: number, column: string) =>
  page.locator(`[data-row="${row}"] [role="gridcell"][data-column="${column}"]`);
const lastEvent = (page: Page) => page.getByTestId('demo.lastEvent');
const input = (page: Page) => page.getByTestId('grid.editor.input');

/** Makes `column` of `row` the active cell with the keyboard, so virtualized columns scroll in. */
async function goTo(page: Page, row: number, column: string): Promise<void> {
  // `id` is pinned, so it is always on screen; the scrolling columns follow it.
  await cell(page, row, 'id').click();
  for (let i = 0; i <= SCROLLING.indexOf(column); i++) await page.keyboard.press('ArrowRight');
  await expect(cell(page, row, column)).toHaveAttribute('data-active', '');
}

/** Edits a cell by Enter, fills the editor and commits with Enter; returns the cell. */
async function editText(page: Page, row: number, column: string, text: string) {
  await goTo(page, row, column);
  await page.keyboard.press('Enter');
  await expect(input(page)).toBeFocused();
  await input(page).fill(text);
  await page.keyboard.press('Enter');
  await expect(input(page)).toHaveCount(0);
  await expect(page.getByRole('grid')).toBeFocused();
  return cell(page, row, column);
}

const event = (name: string, payload: unknown) => `${name} ${JSON.stringify(payload)}`;

test('each editor kind emits its edit and the overlay shows it (criterion 5)', async ({ page }) => {
  const errors = await open(page);

  const typed: [string, string, unknown][] = [
    ['name', 'edited', 'edited'],
    ['score', '3.25', 3.25],
    ['big', '123456789012345678901234567890', { $t: 'bigint', v: '123456789012345678901234567890' }],
    ['price', '0.1000000000000000000001', { $t: 'decimal', v: '0.1000000000000000000001' }],
    ['born', '2024-02-29', { $t: 'date', v: '2024-02-29' }],
    ['alarm', '13:45:00', { $t: 'time', v: '13:45:00' }],
    ['created_at', '2026-09-30 13:45:00+02', { $t: 'timestamp', v: '2026-09-30 13:45:00+02', tz: true }],
    ['ttl', '3 days', { $t: 'interval', v: '3 days' }],
  ];
  for (const [column, text, value] of typed) {
    const edited = await editText(page, 1, column, text);
    await expect(lastEvent(page)).toHaveText(event('edit', { row: 1, column, value }));
    await expect(edited).toHaveAttribute('data-dirty', '');
    // The corner marker: a triangle drawn by the cell's ::after.
    const marker = await edited.evaluate((el) => getComputedStyle(el, '::after').borderTopWidth);
    expect(marker).toBe('7px');
  }
  await expect(cell(page, 1, 'big')).toHaveText('123456789012345678901234567890');

  // Boolean: Space toggles, Enter commits.
  await goTo(page, 2, 'active');
  const before = (await cell(page, 2, 'active').textContent())?.trim();
  await page.keyboard.press('Enter');
  await expect(input(page)).toBeFocused();
  await page.keyboard.press('Space');
  await page.keyboard.press('Enter');
  await expect(lastEvent(page)).toHaveText(
    event('edit', { row: 2, column: 'active', value: before !== 'true' }),
  );

  // Enum: only the listed values.
  await goTo(page, 2, 'status');
  const current = (await cell(page, 2, 'status').textContent())?.trim();
  const choice = current === 'shipped' ? 'paid' : 'shipped';
  await page.keyboard.press('Enter');
  await input(page).selectOption(choice);
  await page.keyboard.press('Enter');
  await expect(lastEvent(page)).toHaveText(event('edit', { row: 2, column: 'status', value: choice }));

  // JSON: the popover editor, validated before the commit, raw text kept.
  await goTo(page, 2, 'payload');
  await page.keyboard.press('Enter');
  const textarea = page.getByTestId('grid.editor.textarea');
  await expect(textarea).toBeFocused();
  await textarea.fill('{"a": ');
  await expect(page.getByTestId('grid.editor.error')).toBeVisible();
  await page.keyboard.press(`${MOD}+Enter`);
  await expect(textarea).toBeVisible();
  await textarea.fill('{"a": 1.10}');
  await page.keyboard.press(`${MOD}+Enter`);
  await expect(textarea).toHaveCount(0);
  await expect(lastEvent(page)).toHaveText(
    event('edit', { row: 2, column: 'payload', value: { $t: 'json', v: '{"a": 1.10}' } }),
  );

  // An invalid date blocks the commit, Escape discards it.
  await goTo(page, 3, 'born');
  const beforeInvalid = await lastEvent(page).textContent();
  await page.keyboard.press('Enter');
  await input(page).fill('2026-02-30');
  await expect(page.getByTestId('grid.editor.error')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(input(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(input(page)).toHaveCount(0);
  await expect(lastEvent(page)).toHaveText(beforeInvalid ?? '');
  await expect(cell(page, 3, 'born')).not.toHaveAttribute('data-dirty', '');

  // Typing starts an edit with that character.
  await goTo(page, 4, 'name');
  await page.keyboard.press('q');
  await expect(input(page)).toHaveValue('q');
  await page.keyboard.press('Tab');
  // Tab emits the edit, then the move (selection-change is the last event).
  await expect(cell(page, 4, 'name')).toHaveText('q');
  await expect(cell(page, 4, 'name')).toHaveAttribute('data-dirty', '');
  await expect(cell(page, 4, 'email')).toHaveAttribute('data-active', '');

  expect(errors).toEqual([]);
});

test('Set NULL, Set DEFAULT, insert and delete rows render in the overlay (criterion 5)', async ({
  page,
}, testInfo) => {
  const errors = await open(page);

  // Set NULL from the context menu.
  await cell(page, 1, 'email').click({ button: 'right' });
  await page.locator('[data-testid="grid.menu.item"][data-id="grid.setNull"]').click();
  await expect(lastEvent(page)).toHaveText(event('set-null', { cells: [{ row: 1, column: 'email' }] }));
  await expect(cell(page, 1, 'email')).toHaveText('NULL');
  await expect(cell(page, 1, 'email')).toHaveAttribute('data-dirty', '');

  // Set DEFAULT.
  await cell(page, 2, 'name').click({ button: 'right' });
  await page.locator('[data-testid="grid.menu.item"][data-id="grid.setDefault"]').click();
  await expect(lastEvent(page)).toHaveText(
    event('edit', { row: 2, column: 'name', value: { $default: true } }),
  );

  // Delete a row: struck through.
  await page.locator('[data-pane="pinned"] [data-row="3"] [data-gutter]').click();
  await page.keyboard.press('Delete');
  await expect(lastEvent(page)).toHaveText(event('delete-rows', { rows: [3] }));
  const deleted = page.locator('[data-pane="scroll"] [data-row="3"]');
  await expect(deleted).toHaveAttribute('data-deleted', '');
  const decoration = await deleted
    .locator('.grid-value')
    .first()
    .evaluate((el) => getComputedStyle(el).textDecorationLine);
  expect(decoration).toBe('line-through');

  // Insert a row: appended after rowCount with a + in the gutter.
  await cell(page, 0, 'name').click({ button: 'right' });
  await page.locator('[data-testid="grid.menu.item"][data-id="grid.insertRow"]').click();
  await expect(lastEvent(page)).toHaveText(event('insert-row', { after: 0 }));
  await expect(page.getByRole('grid')).toHaveAttribute('aria-rowcount', '1002');
  await page.getByRole('grid').focus();
  await page.keyboard.press(`${MOD}+ArrowDown`);
  const inserted = page.locator('[data-pane="pinned"] [data-row="1000"]');
  await expect(inserted).toHaveAttribute('data-inserted', '');
  await expect(inserted.locator('[data-gutter]')).toHaveText('+');
  // The new row is editable; its edit names row 1000.
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('z');
  await page.keyboard.press('Enter');
  await expect(lastEvent(page)).toHaveText(event('edit', { row: 1000, column: 'name', value: 'z' }));

  // Screenshots of the overlay, light and dark.
  await page.keyboard.press(`${MOD}+ArrowUp`);
  await expect(cell(page, 1, 'email')).toHaveAttribute('data-dirty', '');
  await page.screenshot({ path: testInfo.outputPath('editing-overlay-light.png') });
  await page.getByTestId('demo.theme').click();
  await page.screenshot({ path: testInfo.outputPath('editing-overlay-dark.png') });

  expect(errors).toEqual([]);
});

test('read-only: nothing edits, nothing is emitted', async ({ page }) => {
  await open(page, '&readOnly=1');
  await cell(page, 1, 'name').click();
  const before = await lastEvent(page).textContent();
  for (const key of ['Enter', 'F2', 'q', 'Delete']) {
    await page.keyboard.press(key);
    await expect(input(page)).toHaveCount(0);
  }
  await expect(lastEvent(page)).toHaveText(before ?? '');
  await cell(page, 1, 'name').click({ button: 'right' });
  // A read-only grid's menu has no editing items at all (C2 gap 15), only the copy items.
  await expect(page.locator('[data-testid="grid.menu.item"][data-id="grid.copy"]')).toBeVisible();
  for (const id of ['grid.editCell', 'grid.setNull', 'grid.setDefault', 'grid.insertRow'])
    await expect(page.locator(`[data-testid="grid.menu.item"][data-id="${id}"]`)).toHaveCount(0);
});
