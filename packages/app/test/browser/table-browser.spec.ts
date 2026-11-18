import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';

import { lineCount, openApp, runFromPalette, test, type MockApp } from './_harness';

// WP 2.2 in a real browser on the mock core: the 1,000,000-row big_events table (first page, estimated count,
// paging, sorting and filtering, with the SQL shown matching what ran); a keyboard-only walkthrough of browse →
// filter → edit → review → commit, and discard; the row detail panel; light and dark screenshots in test-results/
// (acceptance criteria 1, 3, 6 and 9). Database 1.x §3 (WP 10.1): the foreign-key picker by keyboard alone, axe on
// it open, and Referenced by. Database 1.x §4 (WP 10.2): bulk edit of 3 rows in row detail and paste as new rows
// from a spreadsheet copy, with axe on the preview and light and dark screenshots.

test.describe.configure({ timeout: 180_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const PROD_EU = '0191f0a0-0000-7000-8000-000000000001';
const LOCAL_SQLITE = '0191f0a0-0000-7000-8000-000000000004';

/** Opens a connection from Open Anything, trusting SSH host keys (prod-eu's bastions) once when asked. */
async function openConnection(page: Page, name: string, id: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+P');
  await expect(page.getByTestId('openAnything.input')).toBeFocused();
  await page.keyboard.type(name);
  await expect(page.getByTestId(`openAnything.item.connection.${id}`)).toBeVisible();
  await page.keyboard.press('Enter');
  const header = page.getByTestId('explorer.header.name');
  const hostKey = page.getByTestId('connections.prompt.hostKey.acceptOnce');
  for (let i = 0; i < 10; i++) {
    await expect(header.or(hostKey).first()).toBeVisible();
    if (!(await hostKey.isVisible())) break;
    await hostKey.focus();
    await page.keyboard.press('Enter');
    await expect(hostKey).toBeHidden();
  }
  await expect(header).toHaveText(name);
}

/** Opens a table's data from Open Anything, by keyboard. */
async function openTable(page: Page, name: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+P');
  await expect(page.getByTestId('openAnything.input')).toBeFocused();
  await page.keyboard.type(name);
  await expect(page.locator('[data-testid^="openAnything.item."]').first()).toContainText(name);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tableBrowser.tab')).toBeVisible();
}

/** Presses `key` until `target` holds the focus, proving it can be reached from the keyboard. */
async function pressUntilFocused(page: Page, key: string, target: Locator, limit = 30): Promise<void> {
  await expect(target).toBeVisible();
  for (let i = 0; i < limit; i++) {
    if (await target.evaluate((el) => el === document.activeElement || el.contains(document.activeElement)))
      return;
    await page.keyboard.press(key);
  }
  throw new Error(`Could not reach ${String(target)} with ${key}`);
}

/** Presses Tab until the element is focused, proving it can be reached from the keyboard. */
async function tabTo(page: Page, testId: string): Promise<void> {
  await pressUntilFocused(page, 'Tab', page.getByTestId(testId).first(), 150);
}

const sqlShown = (page: Page) => page.getByTestId('tableBrowser.status.sql');
const cell = (page: Page, row: number, column: string) =>
  page.locator(`[data-row="${row}"] [role="gridcell"][data-column="${column}"]`).first();

// @perf: the first page has a 5-second budget, so it runs alone (README.md).
test(
  'a million rows: first page, estimated count, paging, sorting and filtering',
  { tag: '@perf' },
  async ({ page }, testInfo) => {
    const errors: string[] = [];
    await openApp(page, app, { scenario: 'huge', errors });
    await page.emulateMedia({ colorScheme: 'light' });
    await openConnection(page, 'prod-eu', PROD_EU);

    const started = Date.now();
    await openTable(page, 'big_events');
    await expect(cell(page, 0, 'id')).toHaveText('1');
    expect(Date.now() - started).toBeLessThan(5000);
    await expect(page.getByTestId('tableBrowser.status.count')).toHaveText('About 1,000,000 rows');
    await expect(page.getByTestId('tableBrowser.status.range')).toHaveText('Rows 1–1,000');
    await expect(page.getByTestId('tableBrowser.pager.position')).toContainText('of 1,000');
    await page.screenshot({ path: testInfo.outputPath('table-browser-huge-light.png') });

    await page.getByTestId('tableBrowser.pager.next').click();
    await expect(page.getByTestId('tableBrowser.status.range')).toHaveText('Rows 1,001–2,000');
    await expect(sqlShown(page)).toHaveAttribute('title', /OFFSET 1000/);
    await expect(cell(page, 0, 'id')).toHaveText('1001');

    // Sorting re-queries (back to the first page), and the status line shows the SQL that ran.
    await page.locator('[data-testid="grid.header.cell"]', { hasText: 'c01_number' }).first().click();
    await expect(sqlShown(page)).toHaveAttribute('title', /ORDER BY "c01_number" ASC/, { timeout: 30_000 });
    await expect(page.getByTestId('tableBrowser.status.range')).toHaveText('Rows 1–1,000');

    // A quick filter from the cell's menu re-queries with WHERE.
    await cell(page, 0, 'c01_number').click();
    await page.keyboard.press('Shift+F10');
    await page.locator('[data-testid="grid.menu"] [data-id="filter.eq"]').click();
    await expect(sqlShown(page)).toHaveAttribute('title', /WHERE/, { timeout: 30_000 });
    await expect(page.getByTestId('tableBrowser.filters')).toBeVisible();
    const ran = await sqlShown(page).getAttribute('title');
    await page.getByTestId('tableBrowser.filters.showSql').click();
    await expect(page.getByTestId('tableBrowser.filters.sqlPreview')).toContainText('WHERE');
    const previewed = await page
      .getByTestId('tableBrowser.filters.sqlPreview')
      .locator('.cm-content')
      .innerText();
    expect(previewed.replace(/\s+/g, ' ').trim()).toBe(ran?.replace(/\s+/g, ' ').trim());
    await page.keyboard.press('Escape');
    await page.screenshot({ path: testInfo.outputPath('table-browser-filtered-light.png') });
    expect(errors).toEqual([]);
  },
);

test('keyboard only: browse, filter, edit, review and commit; discard; light and dark', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await page.emulateMedia({ colorScheme: 'light' });
  await openConnection(page, 'local.sqlite', LOCAL_SQLITE);
  await openTable(page, 'countries');
  await expect(page.getByTestId('tableBrowser.status.range')).toContainText('Rows 1–');

  // Filter: Mod+F opens the bar; add a condition, choose the operator and type the value; Enter applies.
  await tabTo(page, 'grid.viewport');
  await page.keyboard.press('ControlOrMeta+F');
  await expect(page.getByTestId('tableBrowser.filters')).toBeVisible();
  await tabTo(page, 'tableBrowser.filters.add');
  await page.keyboard.press('Enter');
  const value = page.locator('[data-testid^="tableBrowser.filters.value."]').first();
  await expect(value).toBeFocused();
  const column = page.locator('[data-testid^="tableBrowser.filters.column."]').first();
  await column.focus();
  await column.selectOption('name');
  const operator = page.locator('[data-testid^="tableBrowser.filters.operator."]').first();
  await operator.focus();
  await operator.selectOption('startsWith');
  await value.focus();
  await page.keyboard.type('Country');
  await page.keyboard.press('Enter');
  await expect(sqlShown(page)).toHaveAttribute('title', /WHERE "name" LIKE/);
  await expect(page.getByTestId('tableBrowser.status.range')).toContainText('Rows 1–');
  await page.screenshot({ path: testInfo.outputPath('table-browser-filters-light.png') });

  // Edit the first row's name: focus the grid, move to the name column, Enter, type, Enter.
  await tabTo(page, 'grid.viewport');
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('grid.editor.input')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('Country Atlantis');
  await page.keyboard.press('Enter');
  await expect(cell(page, 0, 'name')).toHaveText('Country Atlantis');
  await expect(page.getByTestId('tableBrowser.toolbar.pending')).toContainText('1 unsaved change');

  // Add a row (Mod+I), then undo it (Mod+Z) with the grid focused.
  await page.keyboard.press('ControlOrMeta+I');
  await expect(page.getByTestId('tableBrowser.toolbar.pending')).toContainText('2 unsaved changes');
  await page.getByTestId('grid.viewport').focus();
  await page.keyboard.press('ControlOrMeta+Z');
  await expect(page.getByTestId('tableBrowser.toolbar.pending')).toContainText('1 unsaved change');

  // The row detail panel shows the active row (Space), with the staged value.
  await page.keyboard.press(' ');
  await expect(page.getByTestId('rowDetail.panel')).toBeVisible();
  await expect(page.getByTestId('rowDetail.field.name.value')).toHaveValue('Country Atlantis');
  await page.screenshot({ path: testInfo.outputPath('table-browser-edit-light.png') });

  // Review (Mod+S) shows the exact SQL; commit from the keyboard.
  await page.getByTestId('grid.viewport').focus();
  await page.keyboard.press('ControlOrMeta+S');
  await expect(page.getByTestId('edits.review')).toBeVisible();
  // UI-4b: each change in words, the SQL behind "Show the SQL that runs".
  await expect(page.getByTestId('edits.review.change')).toContainText('→ Country Atlantis');
  await page.getByTestId('edits.review.sqlFold.toggle').click();
  await expect(page.getByTestId('edits.review.sql')).toContainText('UPDATE');
  await expect(page.getByTestId('edits.review.sql')).toContainText('Country Atlantis');
  await page.screenshot({ path: testInfo.outputPath('table-browser-review-light.png') });
  await tabTo(page, 'edits.review.commit');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('edits.review')).toBeHidden();
  await expect(page.getByTestId('tableBrowser.toolbar.pending')).toBeHidden();
  await expect(cell(page, 0, 'name')).toHaveText('Country Atlantis');

  // Dark: stage another edit, look at the review, then discard everything.
  await runFromPalette(page, 'toggle theme');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.getByTestId('grid.viewport').focus();
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('Lemuria');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tableBrowser.toolbar.pending')).toContainText('1 unsaved change');
  await page.screenshot({ path: testInfo.outputPath('table-browser-edit-dark.png') });
  await page.keyboard.press('ControlOrMeta+S');
  await expect(page.getByTestId('edits.review.change')).toContainText('→ Lemuria');
  await page.getByTestId('edits.review.sqlFold.toggle').click();
  await expect(page.getByTestId('edits.review.sql')).toContainText('Lemuria');
  await page.screenshot({ path: testInfo.outputPath('table-browser-review-dark.png') });
  await tabTo(page, 'edits.review.discard');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('edits.review')).toBeHidden();
  await expect(page.getByTestId('tableBrowser.toolbar.pending')).toBeHidden();
  await expect(cell(page, 0, 'name')).toHaveText('Country Atlantis');
  expect(errors).toEqual([]);
});

// UI bug hunt, finding 2: in a narrow window the SQL gives way, never the row range or the count.
test('at 1280 px the row range and count show in full beside the SQL', async ({ page }) => {
  const errors: string[] = [];
  await page.setViewportSize({ width: 1280, height: 720 });
  await openApp(page, app, { errors });
  await openConnection(page, 'prod-eu', PROD_EU);
  await openTable(page, 'orders');
  await expect(page.getByTestId('tableBrowser.status.range')).toContainText('Rows 1–');
  const status = await page.getByTestId('tableBrowser.status').boundingBox();
  const sql = await page.getByTestId('tableBrowser.status.sql').boundingBox();
  for (const id of ['tableBrowser.status.range', 'tableBrowser.status.count']) {
    const box = await page.getByTestId(id).boundingBox();
    const whole = await page.getByTestId(id).evaluate((el) => el.scrollWidth <= el.clientWidth);
    expect(whole, id).toBe(true);
    expect((box?.x ?? 0) + (box?.width ?? 0), id).toBeLessThanOrEqual(
      Math.min(sql?.x ?? 0, (status?.x ?? 0) + (status?.width ?? 0)),
    );
  }
  expect(errors).toEqual([]);
});

test('at 800 × 500 the footer puts the pager under the status line, so the SQL keeps its first words', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await openApp(page, app);
  await openConnection(page, 'local.sqlite', LOCAL_SQLITE);
  await openTable(page, 'addresses');
  await expect(page.getByTestId('tableBrowser.status.range')).toContainText('Rows 1–');
  const sql = await page.getByTestId('tableBrowser.status.sql').boundingBox();
  const pager = await page.getByTestId('tableBrowser.pager').boundingBox();
  expect(sql?.width).toBeGreaterThanOrEqual(90);
  expect((sql?.y ?? 0) + (sql?.height ?? 0)).toBeLessThanOrEqual(pager?.y ?? 0);
  for (const id of ['tableBrowser.status.range', 'tableBrowser.status.count']) {
    const whole = await page.getByTestId(id).evaluate((el) => {
      const status = el.parentElement?.getBoundingClientRect();
      return el.getBoundingClientRect().right <= (status?.right ?? 0);
    });
    expect(whole, id).toBe(true);
  }
});

test('a table without a key is read-only and says why; closing with changes asks first', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await openConnection(page, 'local.sqlite', LOCAL_SQLITE);
  await openTable(page, 'event_log');
  await expect(page.getByTestId('tableBrowser.banner.noKey')).toBeVisible();
  await expect(page.getByTestId('tableBrowser.toolbar.addRow')).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('table-browser-no-key-light.png') });

  await openTable(page, 'countries');
  await page.getByTestId('grid.viewport').focus();
  await page.keyboard.press('ControlOrMeta+I');
  await expect(page.getByTestId('tableBrowser.toolbar.pending')).toContainText('1 unsaved change');
  await page.keyboard.press('ControlOrMeta+W');
  await expect(page.getByTestId('tableBrowser.pending')).toBeVisible();
  await tabTo(page, 'tableBrowser.pending.cancel');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tableBrowser.tab')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+W');
  await tabTo(page, 'tableBrowser.pending.discard');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tableBrowser.pending')).toBeHidden();
  expect(errors).toEqual([]);
});

test('foreign keys: pick a customer by name with the keyboard, review one UPDATE, commit; Referenced by', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await page.emulateMedia({ colorScheme: 'light' });
  await openConnection(page, 'local.sqlite', LOCAL_SQLITE);
  await openTable(page, 'orders');
  await expect(page.getByTestId('tableBrowser.status.range')).toContainText('Rows 1–');

  // customer_id is the second column: Enter opens the picker instead of the plain editor.
  await tabTo(page, 'grid.viewport');
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  const input = page.getByTestId('foreignKeys.picker.input');
  await expect(input).toBeFocused();
  await expect(page.getByTestId('grid.editor.input')).toHaveCount(0);

  // Empty text lists the first rows in key order; take the fourth customer's name and search for it.
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  const fourth = page.getByTestId('foreignKeys.picker.option.3');
  await expect(fourth).toBeVisible();
  const id = (await fourth.locator('span').nth(0).innerText()).trim();
  const name = (await fourth.locator('span').nth(1).innerText()).trim();
  expect(name).not.toBe('');
  // A foreign-key cell also holds its "open referenced row" arrow.
  const keyShown = new RegExp(`^${id}\\b`);
  await page.keyboard.type(name);
  await expect(page.getByTestId('foreignKeys.picker.option.0')).toContainText(name);
  await expect(page.getByTestId('foreignKeys.picker.footer')).toContainText('customers · shown by full_name');
  await page.screenshot({ path: testInfo.outputPath('fk-picker-light.png') });

  // axe on the open picker: no serious or critical violations.
  const results = await new AxeBuilder({ page })
    .include('[data-testid="foreignKeys.picker"]')
    .include('[data-testid="foreignKeys.picker.list"]')
    .analyze();
  expect(
    results.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);

  await page.keyboard.press('Enter');
  await expect(page.getByTestId('foreignKeys.picker')).toBeHidden();
  await expect(cell(page, 0, 'customer_id')).toHaveText(keyShown);
  await expect(page.getByTestId('tableBrowser.toolbar.pending')).toContainText('1 unsaved change');

  // The review shows exactly one UPDATE; commit from the keyboard.
  await page.getByTestId('grid.viewport').focus();
  await page.keyboard.press('ControlOrMeta+S');
  await expect(page.getByTestId('edits.review')).toBeVisible();
  await page.getByTestId('edits.review.sqlFold.toggle').click();
  const statements = page.getByTestId('edits.review.sql').locator('.cm-line');
  await expect(statements).toHaveCount(1);
  await expect(statements.first()).toContainText('UPDATE');
  await expect(statements.first()).toContainText('customer_id');
  await tabTo(page, 'edits.review.commit');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('edits.review')).toBeHidden();
  await expect(page.getByTestId('tableBrowser.toolbar.pending')).toBeHidden();
  await expect(cell(page, 0, 'customer_id')).toHaveText(keyShown);

  // Dark: the picker again, for its screenshot; Escape leaves the cell as it was.
  await runFromPalette(page, 'toggle theme');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.getByTestId('grid.viewport').focus();
  await page.keyboard.press('Enter');
  await expect(input).toBeFocused();
  await expect(page.getByTestId('foreignKeys.picker.option.0')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('fk-picker-dark.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('foreignKeys.picker')).toBeHidden();
  await expect(page.getByTestId('tableBrowser.toolbar.pending')).toBeHidden();

  // Referenced by from a customer row opens orders filtered to that customer.
  await openTable(page, 'customers');
  await cell(page, 0, 'id').click();
  const customer = await cell(page, 0, 'id').innerText();
  await page.keyboard.press('Shift+F10');
  await page.getByTestId('grid.menu.submenu').filter({ hasText: 'Referenced by' }).click();
  await page.getByTestId('grid.menu.item').filter({ hasText: 'orders · customer_id' }).click();
  await expect(page.getByTestId('tableBrowser.tab')).toBeVisible();
  await expect(sqlShown(page)).toHaveAttribute('title', new RegExp(`WHERE .*"customer_id" = ${customer}`), {
    timeout: 30_000,
  });
  expect(errors).toEqual([]);
});

/**
 * The submenu `trigger` opened sits beside the trigger without covering it and inside the window: on the right when
 * it fits there, else on the left.
 */
async function expectSubmenuBeside(page: Page, trigger: Locator): Promise<void> {
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const submenu = page.locator(`[id="${await trigger.getAttribute('aria-controls')}"]`);
  await expect(submenu).toBeVisible();
  const windowWidth = page.viewportSize()?.width ?? 0;
  await expect
    .poll(async () => {
      const from = await trigger.boundingBox();
      const box = await submenu.boundingBox();
      if (!from || !box) return 'not shown';
      if (box.x < 0 || box.x + box.width > windowWidth) return 'outside the window';
      const fitsRight = from.x + from.width + box.width <= windowWidth;
      if (box.x >= from.x + from.width - 1) return fitsRight ? 'beside' : 'right, with no room there';
      if (box.x + box.width <= from.x + 1) return fitsRight ? 'left, with room on the right' : 'beside';
      return 'over the menu';
    })
    .toBe('beside');
}

/** Moves the pointer from the middle of `from` to the middle of `to` in small steps, as a hand would. */
async function glide(page: Page, from: Locator, to: Locator): Promise<void> {
  const start = await from.boundingBox();
  const end = await to.boundingBox();
  if (!start || !end) throw new Error('glide: an element is not shown');
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 20 });
}

/** Opens local.sqlite's customers table, with a marker on the clipboard that a copy replaces. */
async function openCustomers(page: Page, errors: string[]): Promise<void> {
  await openApp(page, app, { errors });
  await openConnection(page, 'local.sqlite', LOCAL_SQLITE);
  await openTable(page, 'customers');
  await expect(page.getByTestId('tableBrowser.status.range')).toContainText('Rows 1–');
  await copyToClipboard(page, 'nothing copied yet');
}

const submenuTrigger = (page: Page, label: string) =>
  page.getByTestId('grid.menu.submenu').filter({ hasText: label });
const menuItem = (page: Page, id: string) =>
  page.getByTestId('grid.menu.item').and(page.locator(`[data-id="${id}"]`));
const referencingOrders = (page: Page) =>
  page.getByTestId('grid.menu.item').filter({ hasText: 'orders · customer_id' });
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

test('a cell menu at the window’s right edge: Copy as and Referenced by open to its left, by mouse', async ({
  page,
}) => {
  const errors: string[] = [];
  await openCustomers(page, errors);
  const copyAs = submenuTrigger(page, 'Copy as');
  const referencedBy = submenuTrigger(page, 'Referenced by');

  // With room on the right, a submenu opens there.
  await cell(page, 0, 'id').click({ button: 'right' });
  await copyAs.hover();
  await expectSubmenuBeside(page, copyAs);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('grid.menu')).toBeHidden();

  // Right-click against the right edge: once where the menu still fits right of the pointer, once where it flips left
  // of it. Neither leaves the submenu room on the right. The pointer glides into it the first time, and jumps
  // straight from the trigger to the item the second (a quick flick: a single move, as Playwright's click makes).
  const grid = await page.getByTestId('grid.viewport').boundingBox();
  const row = await cell(page, 0, 'id').boundingBox();
  if (!grid || !row) throw new Error('The grid is not shown');
  const y = row.y + row.height / 2;
  for (const inset of [240, 24]) {
    await page.mouse.click(grid.x + grid.width - inset, y, { button: 'right' });
    await copyAs.click();
    await expectSubmenuBeside(page, copyAs);
    if (inset === 240) await glide(page, copyAs, menuItem(page, 'grid.copyAs.csv'));
    await menuItem(page, 'grid.copyAs.csv').click();
    await expect(page.getByTestId('grid.menu')).toBeHidden();
    await expect.poll(() => clipboard(page)).not.toBe('nothing copied yet');
    await copyToClipboard(page, 'nothing copied yet');
  }

  await page.mouse.click(grid.x + grid.width - 24, y, { button: 'right' });
  await referencedBy.click();
  await expectSubmenuBeside(page, referencedBy);
  await referencingOrders(page).click();
  await expect(sqlShown(page)).toHaveAttribute('title', /WHERE .*"customer_id" = /, { timeout: 30_000 });
  expect(errors).toEqual([]);
});

test('a cell menu at the window’s right edge: Copy as and Referenced by open to its left, by keyboard', async ({
  page,
}) => {
  const errors: string[] = [];
  await openCustomers(page, errors);
  const copyAs = submenuTrigger(page, 'Copy as');
  const referencedBy = submenuTrigger(page, 'Referenced by');

  // The last column sits at the right edge; Shift+F10 opens the menu at its active cell.
  await tabTo(page, 'grid.viewport');
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('ControlOrMeta+ArrowRight');
  await page.keyboard.press('Shift+F10');
  await pressUntilFocused(page, 'ArrowDown', copyAs);
  await page.keyboard.press('ArrowRight');
  await expectSubmenuBeside(page, copyAs);
  await pressUntilFocused(page, 'ArrowDown', menuItem(page, 'grid.copyAs.csv'));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('grid.menu')).toBeHidden();
  await expect.poll(() => clipboard(page)).not.toBe('nothing copied yet');

  await page.keyboard.press('Shift+F10');
  await pressUntilFocused(page, 'ArrowDown', referencedBy);
  await page.keyboard.press('ArrowRight');
  await expectSubmenuBeside(page, referencedBy);
  await pressUntilFocused(page, 'ArrowDown', referencingOrders(page));
  await page.keyboard.press('Enter');
  await expect(sqlShown(page)).toHaveAttribute('title', /WHERE .*"customer_id" = /, { timeout: 30_000 });
  expect(errors).toEqual([]);
});

test('the columns menu with no room on its right: Pin opens to its left and takes a straight click', async ({
  page,
}) => {
  const errors: string[] = [];
  await openCustomers(page, errors);
  const columns = page.getByTestId('tableBrowser.toolbar.columns');
  const pin = page.getByTestId('tableBrowser.columns.pinMenu');
  const pinEmail = page.getByTestId('tableBrowser.columns.pin.email');

  // Narrow the window until the menu still fits but its submenu doesn't on the right. A narrower window can fold the
  // sidebar to icons (UI-1), which moves the menu left: measure again until the width holds.
  const height = page.viewportSize()?.height;
  if (!height) throw new Error('The page has no viewport');
  for (let i = 0; i < 4; i++) {
    await columns.click();
    const menu = await page.getByTestId('tableBrowser.columns.menu').boundingBox();
    if (!menu) throw new Error('The columns menu is not shown');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tableBrowser.columns.menu')).toHaveCount(0);
    const width = Math.ceil(menu.x + menu.width) + 40;
    if (width === page.viewportSize()?.width) break;
    await page.setViewportSize({ width, height });
  }

  // The pointer jumps straight from the trigger to the item (a single move, as Playwright's click makes).
  await columns.click();
  await pin.click();
  await expectSubmenuBeside(page, pin);
  const submenu = await page.locator(`[id="${await pin.getAttribute('aria-controls')}"]`).boundingBox();
  const trigger = await pin.boundingBox();
  expect(
    submenu && trigger && submenu.x + submenu.width <= trigger.x + 1,
    'the submenu opens on the left',
  ).toBe(true);
  await pinEmail.click();
  await expect(pinEmail).toHaveAttribute('aria-checked', 'true');
  expect(errors).toEqual([]);
});

/** Puts `text` on the clipboard, as a copy from a spreadsheet would. */
async function copyToClipboard(page: Page, text: string): Promise<void> {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
}

/** axe on an open element: no serious or critical violations. */
async function expectNoSeriousViolations(page: Page, selector: string): Promise<void> {
  const results = await new AxeBuilder({ page }).include(selector).analyze();
  expect(
    results.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
}

test('bulk edit: set a value on 3 rows in row detail, review 3 UPDATEs, one undo; light and dark', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  // Wide enough for the orders table's notes column beside the sidebar (UI-1) and the row detail panel.
  await page.setViewportSize({ width: 1600, height: page.viewportSize()?.height ?? 900 });
  await openApp(page, app, { errors });
  await page.emulateMedia({ colorScheme: 'light' });
  await openConnection(page, 'local.sqlite', LOCAL_SQLITE);
  await openTable(page, 'orders');
  await expect(page.getByTestId('tableBrowser.status.range')).toContainText('Rows 1–');

  // Select rows 1–3 and open "Edit 3 rows…" from the menu at the active cell.
  await cell(page, 0, 'notes').click();
  await cell(page, 2, 'notes').click({ modifiers: ['Shift'] });
  await page.keyboard.press('Shift+F10');
  await page.locator('[data-testid="grid.menu"] [data-id="row.bulkEdit"]').click();
  await expect(page.getByTestId('rowDetail.bulk.count')).toHaveText('Editing 3 rows');
  // rowDetail.show focuses the first editable field: id is the key, so read-only with its reason.
  await expect(page.getByTestId('rowDetail.field.id.unique')).toHaveText('unique: one value per row');
  await expect(page.getByTestId('rowDetail.field.customer_id.value')).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath('bulk-edit-light.png') });

  // currency is NOT NULL, so its editor shows (notes is often NULL on all three, shown by its NULL box). No fixture
  // row has GBP, so all 3 change.
  const currency = page.getByTestId('rowDetail.field.currency.value');
  await currency.fill('GBP');
  await currency.press('Tab');
  await expect(page.getByTestId('tableBrowser.toolbar.pending')).toContainText('3 unsaved changes');
  await expect(currency).toHaveValue('GBP');
  for (const row of [0, 1, 2]) await expect(cell(page, row, 'currency')).toHaveText('GBP');

  // Review lists one UPDATE per row; cancel, then one Mod+Z in the grid undoes all three.
  await page.getByTestId('grid.viewport').focus();
  await page.keyboard.press('ControlOrMeta+S');
  await expect(page.getByTestId('edits.review')).toBeVisible();
  await page.getByTestId('edits.review.sqlFold.toggle').click();
  const statements = page.getByTestId('edits.review.sql').locator('.cm-line');
  await expect(statements).toHaveCount(3);
  for (const index of [0, 1, 2])
    await expect(statements.nth(index)).toContainText(/^UPDATE .*currency.*WHERE/);
  await page.getByTestId('edits.review.cancel').click();
  await expect(page.getByTestId('edits.review')).toBeHidden();

  await runFromPalette(page, 'toggle theme');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.screenshot({ path: testInfo.outputPath('bulk-edit-dark.png') });
  await page.getByTestId('grid.viewport').focus();
  await page.keyboard.press('ControlOrMeta+Z');
  await expect(page.getByTestId('tableBrowser.toolbar.pending')).toBeHidden();
  expect(errors).toEqual([]);
});

test('paste as new rows: 25 rows with a header from a spreadsheet, ⇧⌘V, Enter; axe; light and dark', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await page.emulateMedia({ colorScheme: 'light' });
  await openConnection(page, 'local.sqlite', LOCAL_SQLITE);
  await openTable(page, 'customers');
  await expect(page.getByTestId('tableBrowser.status.range')).toContainText('Rows 1–');

  const lines = Array.from({ length: 25 }, (_, i) => `Pasted ${i + 1}\tpasted${i + 1}@example.com\t${i}`);
  await copyToClipboard(page, ['full_name\temail\tloyalty_points', ...lines].join('\n') + '\n');
  await tabTo(page, 'grid.viewport');
  await page.keyboard.press('ControlOrMeta+Shift+V');
  await expect(page.getByTestId('edits.pasteRows')).toBeVisible();
  await expect(page.getByTestId('edits.pasteRows.title')).toHaveText('Paste 25 rows into customers');
  await expect(page.getByTestId('edits.pasteRows.header')).toHaveAttribute('data-state', 'checked');
  await expect(page.getByTestId('edits.pasteRows.map.1')).toHaveValue('email');
  await expect(page.getByTestId('edits.pasteRows.add')).toHaveText('Add 25 rows');
  await expect(page.getByTestId('edits.pasteRows.add')).toBeFocused();
  await expectNoSeriousViolations(page, '[data-testid="edits.pasteRows"]');
  await page.screenshot({ path: testInfo.outputPath('paste-rows-light.png') });
  // Cancel stages nothing; the preview opens again in dark.
  await page.getByTestId('edits.pasteRows.cancel').click();
  await expect(page.getByTestId('edits.pasteRows')).toBeHidden();
  await expect(page.getByTestId('tableBrowser.toolbar.pending')).toBeHidden();
  await runFromPalette(page, 'toggle theme');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.getByTestId('grid.viewport').focus();
  await page.keyboard.press('ControlOrMeta+Shift+V');
  await expect(page.getByTestId('edits.pasteRows.add')).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath('paste-rows-dark.png') });

  await page.keyboard.press('Enter');
  await expect(page.getByTestId('edits.pasteRows')).toBeHidden();
  await expect(page.getByTestId('tableBrowser.toolbar.pending')).toContainText('25 unsaved changes');
  await page.getByTestId('grid.viewport').focus();
  await page.keyboard.press('ControlOrMeta+S');
  // One line in words per new row (UI-4b); the SQL editor draws only the lines in view, so count the list.
  await expect(page.getByTestId('edits.review.change')).toHaveCount(25);
  await expect(page.getByTestId('edits.review.change').first()).toContainText('New row');
  await page.getByTestId('edits.review.sqlFold.toggle').click();
  const statements = page.getByTestId('edits.review.sql').locator('.cm-line');
  await expect(statements.first()).toContainText(/^INSERT INTO .*customers/);
  await expect(statements.first()).not.toContainText('"id"');
  await page.getByTestId('edits.review.cancel').click();
  await page.getByTestId('grid.viewport').focus();
  await page.keyboard.press('ControlOrMeta+Z');
  await expect(page.getByTestId('tableBrowser.toolbar.pending')).toBeHidden();
  expect(errors).toEqual([]);
});

// Hunt 5, design question 7: at the default 1200 × 800, with History open in the right panel, the unsaved-change pill
// keeps one line and History's filters keep their words.
test('at 1200 × 800 with History open, the pending pill keeps one line and the filters their words', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await page.setViewportSize({ width: 1200, height: 800 });
  await openApp(page, app, { errors });
  await openConnection(page, 'local.sqlite', LOCAL_SQLITE);
  await openTable(page, 'countries');
  await page.keyboard.press('ControlOrMeta+Shift+H');
  await expect(page.getByTestId('history.panel')).toBeVisible();
  await tabTo(page, 'grid.viewport');
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('grid.editor.input')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('Country Atlantis');
  await page.keyboard.press('Enter');
  const pending = page.getByTestId('tableBrowser.toolbar.pending');
  await expect(pending).toHaveText('1 unsaved change');
  // One line; when the panel is too narrow for the whole pill, its words are cut, whole in its title.
  expect(await lineCount(pending)).toBe(1);
  await expect(pending).toHaveAttribute('title', '1 unsaved change');
  await page.screenshot({ path: testInfo.outputPath('table-browser-1200-history.png') });
  for (const id of ['history.filter.connection', 'history.filter.status', 'history.filter.range']) {
    const whole = await page.getByTestId(id).evaluate((el) => {
      const select = el as HTMLSelectElement;
      const width = select.getBoundingClientRect().width;
      const { width: w, flex } = select.style;
      select.style.width = 'max-content';
      select.style.flex = 'none';
      const natural = select.getBoundingClientRect().width;
      select.style.width = w;
      select.style.flex = flex;
      return width >= natural - 0.5;
    });
    expect(whole, id).toBe(true);
  }
  expect(errors).toEqual([]);
});
