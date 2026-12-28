import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { Page } from '@playwright/test';
import type { ConnectionConfig } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

import { expect, reloadApp, test } from '../fixtures/app';
import type { PickPaths } from '../fixtures/dialogs';
import { type Grid, pagesFor } from '../pages';
import { sqliteConnection } from '../seed/connections';
import { loadFixture, querySql, runSql } from '../seed/fixtures';
import { newQuery, openSaved, recordClipboard, stubFileDialogs, userFolder } from './helpers';

// The data grid and table browsing (00 §4 DATA-1…15): pagination, sorting, the filter builder, column layout,
// staged editing, foreign keys, bulk edit, paste as new rows, row detail, copy formats, faithful values and
// read-only tables.

/** 2,500 numbered rows, for paging and sorting. */
const NUMBERS = [
  `CREATE TABLE suite_numbers (id INTEGER PRIMARY KEY, n INTEGER NOT NULL, label TEXT, flag TEXT DEFAULT 'new')`,
  `INSERT INTO suite_numbers (id, n, label, flag)
   WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 2500)
   SELECT i, i % 7, 'row ' || i, 'old' FROM s`,
].join(';\n');

async function openNumbers(page: Page, core: CoreClient, pick: PickPaths): Promise<ConnectionConfig> {
  const connection = await sqliteConnection(core, pick, { name: 'shop' });
  await loadFixture(core, connection.id, 'sqlite');
  await runSql(core, connection.id, NUMBERS);
  await reloadApp(page);
  await openSaved(page, 'shop');
  const { explorer, tableBrowser, grid } = pagesFor(page);
  await explorer.open('suite_numbers');
  await tableBrowser.expectOpen();
  await grid.waitForRows();
  return connection;
}

test(
  'server-side pages of 1,000 rows by default, a configurable page size, an estimated count then an exact one',
  { tag: ['@DATA-2'] },
  async ({ page, core, pick }) => {
    await openNumbers(page, core, pick);
    const { tableBrowser, grid } = pagesFor(page);
    await expect(tableBrowser.range).toHaveText('Rows 1–1,000');
    await expect(tableBrowser.count()).toContainText('rows');
    await tableBrowser.countExactly();
    await expect(tableBrowser.count()).toHaveText('2,500 rows');

    await tableBrowser.nextPage();
    await expect(tableBrowser.range).toHaveText('Rows 1,001–2,000');
    await tableBrowser.expectSql(/OFFSET 1000/);
    await expect.poll(() => grid.cellText(0, 'id')).toBe('1001');

    const smaller = (await tableBrowser.pageSizes()).map(Number).find((size) => size < 1000);
    if (smaller === undefined) throw new Error('No page size below 1,000.');
    await tableBrowser.pageSize(smaller);
    await expect(tableBrowser.range).toHaveText(`Rows 1–${smaller.toLocaleString('en-US')}`);
    await tableBrowser.expectSql(new RegExp(`LIMIT ${smaller}`));
  },
);

test(
  'sort by one column, then by several: the server sorts table data',
  { tag: ['@DATA-3'] },
  async ({ page, core, pick }) => {
    await openNumbers(page, core, pick);
    const { tableBrowser, grid } = pagesFor(page);
    await grid.sortBy('n');
    await tableBrowser.expectSql(/ORDER BY "n" ASC/);
    await expect.poll(() => grid.cellText(0, 'n')).toBe('0');
    await grid.sortBy('id', true);
    await tableBrowser.expectSql(/ORDER BY "n" ASC, "id" ASC/);
    await expect.poll(() => grid.cellText(0, 'id')).toBe('7');
  },
);

test(
  'the filter builder: nested AND/OR, a raw condition, enabling and disabling, the generated SQL, quick filters',
  { tag: ['@DATA-4'] },
  async ({ page, core, pick }) => {
    await openNumbers(page, core, pick);
    const { tableBrowser, grid } = pagesFor(page);
    await tableBrowser.openFilters();
    await tableBrowser.addCondition('n', 'eq', '3');
    const group = await tableBrowser.addGroup('or');
    await tableBrowser.addCondition('label', 'startsWith', 'row 1', group);
    const raw = await tableBrowser.addRawCondition('id < 100');
    await tableBrowser.applyFilters();
    await tableBrowser.expectSql(/WHERE/);
    const sql = await tableBrowser.filterSql();
    expect(sql).toMatch(/"n" = /);
    expect(sql).toMatch(/LIKE/);
    expect(sql).toMatch(/\(id < 100\)/);
    expect(sql).toBe((await tableBrowser.ranSql()).replace(/\s+/g, ' ').trim());
    expect(Number(await grid.cellText(0, 'n'))).toBe(3);

    // A disabled condition drops out of the SQL.
    await tableBrowser.setEnabled(raw, false);
    await tableBrowser.applyFilters();
    await expect.poll(async () => tableBrowser.ranSql()).not.toMatch(/id < 100/);

    // Quick filter from a cell's menu, and from a column header.
    await grid.menu(0, 'label', 'filter.eq');
    await tableBrowser.expectSql(/"label" = /);
    await grid.headerFilter('flag');
    await expect(tableBrowser.filterBar()).toBeVisible();
  },
);

test(
  'columns can be resized, reordered, hidden and pinned, and the layout is remembered per table',
  { tag: ['@DATA-5'] },
  async ({ page, core, pick }) => {
    await openNumbers(page, core, pick);
    const { tableBrowser, grid, shell, explorer } = pagesFor(page);
    const before = await grid.width('label');
    const after = await grid.resize('label', 120);
    expect(after).toBeGreaterThan(before + 60);

    await grid.moveColumn('label', 'id');
    await expect.poll(() => grid.columns()).toEqual(['label', 'id', 'n', 'flag']);
    await tableBrowser.toggleColumn('flag');
    await expect(grid.header('flag')).toHaveCount(0);
    await tableBrowser.pinColumn('n');

    // Reopen the table: the layout comes back.
    await shell.closeTab(/suite_numbers/);
    await explorer.open('suite_numbers');
    await tableBrowser.expectOpen();
    await grid.waitForRows();
    await expect(grid.header('flag')).toHaveCount(0);
    await expect.poll(() => grid.width('label')).toBeGreaterThan(before + 60);
    expect((await grid.columns()).indexOf('label')).toBeLessThan((await grid.columns()).indexOf('id'));
  },
);

test(
  'staged editing: edit, NULL, DEFAULT, paste, insert, duplicate, delete, undo and redo, review then commit',
  { tag: ['@DATA-6', '@SAFE-5'] },
  async ({ page, core, pick }) => {
    const connection = await openNumbers(page, core, pick);
    const { tableBrowser, grid, editsReview } = pagesFor(page);
    await recordClipboard(page);

    await grid.edit(0, 'label', 'first');
    expect(await grid.isDirty(0, 'label')).toBe(true);
    await grid.menu(1, 'label', 'grid.setNull');
    expect(await grid.isNull(1, 'label')).toBe(true);
    await grid.menu(2, 'flag', 'grid.setDefault');
    // Paste: copy row 3's label, paste it into row 4's.
    await grid.select(3, 'label');
    await grid.copy();
    await grid.select(4, 'label');
    await page.keyboard.press('ControlOrMeta+V');
    await expect.poll(() => grid.cellText(4, 'label')).toBe('row 4');
    expect(await grid.isDirty(4, 'label')).toBe(true);

    // Undo and redo.
    await grid.viewport.focus();
    await page.keyboard.press('ControlOrMeta+Z');
    await expect.poll(() => grid.isDirty(4, 'label')).toBe(false);
    await page.keyboard.press('ControlOrMeta+Shift+Z');
    await expect.poll(() => grid.isDirty(4, 'label')).toBe(true);

    // Duplicate row 5 and delete row 6.
    await grid.select(5, 'id');
    await tableBrowser.duplicateRows();
    await grid.select(6, 'id');
    await tableBrowser.deleteRows();
    await expect(tableBrowser.pending).toContainText('changes');

    // Review the exact SQL, then commit in one transaction.
    await tableBrowser.review();
    const statements = (await editsReview.statementTexts()).join('\n');
    expect(statements).toMatch(/UPDATE .*suite_numbers.*first/);
    expect(statements).toMatch(/NULL/);
    // DEFAULT stages the column's default value.
    expect(statements).toMatch(/"flag" = 'new'/);
    expect(statements).toMatch(/INSERT/);
    expect(statements).toMatch(/DELETE/);
    await editsReview.commit();
    await expect(tableBrowser.pending).toBeHidden();
    expect(
      await querySql(core, connection.id, 'SELECT label FROM suite_numbers WHERE id IN (1, 2) ORDER BY id'),
    ).toEqual([['first'], [null]]);
    expect(await querySql(core, connection.id, 'SELECT flag FROM suite_numbers WHERE id = 3')).toEqual([
      ['new'],
    ]);
    expect(await querySql(core, connection.id, 'SELECT count(*) FROM suite_numbers')).toEqual([[2500]]);

    // Discard: nothing reaches the database.
    await grid.edit(0, 'label', 'never');
    await tableBrowser.discard();
    await expect(tableBrowser.pending).toBeHidden();
    expect(await querySql(core, connection.id, 'SELECT label FROM suite_numbers WHERE id = 1')).toEqual([
      ['first'],
    ]);
  },
);

test(
  'jump from a foreign-key cell to the referenced row',
  { tag: ['@DATA-7'] },
  async ({ page, core, pick }) => {
    const connection = await sqliteConnection(core, pick, { name: 'shop' });
    await loadFixture(core, connection.id, 'sqlite');
    await reloadApp(page);
    await openSaved(page, 'shop');
    const { explorer, tableBrowser, grid, shell } = pagesFor(page);
    await explorer.open('suite_orders');
    await grid.waitForRows();
    await grid.followForeignKey(2, 'customer_id');
    await expect(shell.activeTab()).toContainText('suite_customers');
    await tableBrowser.expectSql(/WHERE .*"id" = /);
    await expect.poll(() => grid.cellText(0, 'name')).toBe('Grace');
  },
);

/**
 * Picks order 3's customer by name with the keyboard ("Lin" finds Linus, id 3), checks the review shows exactly one
 * UPDATE, commits it and reads the row back (DATA-12).
 */
async function pickCustomerByName(page: Page, core: CoreClient, connectionId: string): Promise<void> {
  const { explorer, tableBrowser, grid, editsReview } = pagesFor(page);
  await explorer.open('suite_orders');
  await tableBrowser.expectOpen();
  await grid.waitForRows();
  await grid.pickForeignKey(2, 'customer_id', 'Lin', 'Linus');
  // A foreign-key cell also holds its "open referenced row" arrow.
  await expect.poll(() => grid.cellText(2, 'customer_id')).toMatch(/^3\b/);
  expect(await grid.isDirty(2, 'customer_id')).toBe(true);
  await tableBrowser.review();
  const statements = await editsReview.statementTexts();
  expect(statements).toHaveLength(1);
  expect(statements[0]).toMatch(/^UPDATE .*suite_orders.*customer_id/);
  await editsReview.commit();
  await expect(tableBrowser.pending).toBeHidden();
  expect(await querySql(core, connectionId, 'SELECT customer_id FROM suite_orders WHERE id = 3')).toEqual([
    [3],
  ]);
}

test(
  'pick a foreign-key value by name on SQLite, a composite key included, and commit',
  { tag: ['@DATA-12'] },
  async ({ page, core, pick }) => {
    const connection = await sqliteConnection(core, pick, { name: 'shop' });
    await loadFixture(core, connection.id, 'sqlite');
    await runSql(
      core,
      connection.id,
      `CREATE TABLE suite_regions (country TEXT NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL,
         PRIMARY KEY (country, code));
       INSERT INTO suite_regions VALUES ('NZ', 'WGN', 'Wellington'), ('NZ', 'AKL', 'Auckland');
       CREATE TABLE suite_offices (id INTEGER PRIMARY KEY, country TEXT, region TEXT,
         FOREIGN KEY (country, region) REFERENCES suite_regions (country, code));
       INSERT INTO suite_offices VALUES (1, 'NZ', 'WGN')`,
    );
    await reloadApp(page);
    await openSaved(page, 'shop');
    await pickCustomerByName(page, core, connection.id);

    // A two-column key: one pick fills both columns, staged as one change.
    const { explorer, tableBrowser, grid, editsReview } = pagesFor(page);
    await explorer.open('suite_offices');
    await tableBrowser.expectOpen();
    await grid.waitForRows();
    await grid.pickForeignKey(0, 'region', 'Auck', 'Auckland');
    await expect.poll(() => grid.cellText(0, 'region')).toMatch(/^AKL\b/);
    await tableBrowser.expectPending(1);
    await tableBrowser.review();
    expect(await editsReview.statementTexts()).toHaveLength(1);
    await editsReview.commit();
    expect(await querySql(core, connection.id, 'SELECT country, region FROM suite_offices')).toEqual([
      ['NZ', 'AKL'],
    ]);
  },
);

test(
  'open the rows that reference a row, then count them on request',
  { tag: ['@DATA-13'] },
  async ({ page, core, pick }) => {
    const connection = await sqliteConnection(core, pick, { name: 'shop' });
    await loadFixture(core, connection.id, 'sqlite');
    await reloadApp(page);
    await openSaved(page, 'shop');
    const { explorer, tableBrowser, grid, shell, rowDetail } = pagesFor(page);
    await explorer.open('suite_customers');
    await grid.waitForRows();
    // Ada (id 1) has two orders.
    await grid.referencedBy(0, 'name', 'suite_orders · customer_id');
    await expect(shell.activeTab()).toContainText('suite_orders');
    await tableBrowser.expectSql(/WHERE .*"customer_id" = 1/);
    await expect(tableBrowser.range).toHaveText('Rows 1–2');

    // Row detail: Count runs only when asked.
    await shell.activateTab(/suite_customers/);
    await grid.select(0, 'name');
    await tableBrowser.showRowDetail();
    // The v2 row detail words its line "suite_orders.customer_id points here"; the grid's submenu keeps the dot.
    const line = rowDetail.referencedBy('suite_orders.customer_id');
    await expect(line).toBeVisible();
    await expect(line.locator('[data-testid$=".result"]')).toHaveCount(0);
    await expect(await rowDetail.count('suite_orders.customer_id')).toHaveText('2 rows');
    expect(
      await querySql(core, connection.id, 'SELECT count(*) FROM suite_orders WHERE customer_id = 1'),
    ).toEqual([[2]]);
  },
);

test.describe('foreign keys on Postgres', () => {
  test.use({ requires: ['postgres'] });

  test(
    'pick a foreign-key value by name and commit',
    { tag: ['@DATA-12'] },
    async ({ page, core, databases }) => {
      const db = await databases.create('postgres');
      await loadFixture(core, db.connection.id, 'postgres');
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      await pickCustomerByName(page, core, db.connection.id);
    },
  );
});

test.describe('foreign keys on MySQL', () => {
  test.use({ requires: ['mysql'] });

  test(
    'pick a foreign-key value by name and commit',
    { tag: ['@DATA-12'] },
    async ({ page, core, databases }) => {
      const db = await databases.create('mysql');
      await loadFixture(core, db.connection.id, 'mysql');
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      await pickCustomerByName(page, core, db.connection.id);
    },
  );

  test(
    'Open referenced row follows a key into another database',
    { tag: ['@DATA-7'] },
    async ({ page, core, databases }) => {
      const customers = await databases.create('mysql');
      const orders = await databases.create('mysql');
      await loadFixture(core, customers.connection.id, 'mysql');
      await runSql(
        core,
        orders.connection.id,
        `CREATE TABLE suite_orders (id INT PRIMARY KEY, customer_id INT NOT NULL,
           FOREIGN KEY (customer_id) REFERENCES \`${customers.name}\`.suite_customers (id));
         INSERT INTO suite_orders VALUES (1, 2)`,
      );
      await reloadApp(page);
      await openSaved(page, orders.connection.name);
      const { explorer, tableBrowser, grid, shell } = pagesFor(page);
      await explorer.open('suite_orders');
      await grid.waitForRows();
      await grid.followForeignKey(0, 'customer_id');
      // The orders database has no suite_customers: Grace can only come from the other database's table.
      await expect(shell.activeTab()).toContainText('suite_customers');
      await tableBrowser.expectOpen();
      await expect.poll(() => grid.cellText(0, 'name')).toBe('Grace');
    },
  );
});

/** 15 tasks: `title` is unique, `status` starts open (database 1.x §4, DATA-14). */
const TASKS = {
  sqlite: [
    `CREATE TABLE suite_tasks (id INTEGER PRIMARY KEY, title TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'open')`,
    `INSERT INTO suite_tasks (id, title)
     WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 15) SELECT i, 'task ' || i FROM s`,
  ].join(';\n'),
  postgres: [
    `CREATE TABLE suite_tasks (id SERIAL PRIMARY KEY, title TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'open')`,
    `INSERT INTO suite_tasks (title) SELECT 'task ' || i FROM generate_series(1, 15) AS i`,
  ].join(';\n'),
};

/**
 * Selects 12 rows, edits them together in row detail (Edit 12 rows…), reviews 12 UPDATEs, commits and reads them back
 * (DATA-14). The unique column is read-only there.
 */
async function bulkEditTasks(page: Page, core: CoreClient, connectionId: string): Promise<void> {
  const { explorer, tableBrowser, grid, editsReview, rowDetail } = pagesFor(page);
  await explorer.open('suite_tasks');
  await tableBrowser.expectOpen();
  await grid.waitForRows();
  await grid.selectRows(0, 11, 'status');
  await grid.menuAtActive('row.bulkEdit');
  await expect(rowDetail.bulkCount()).toHaveText('Editing 12 rows');
  await expect(tableBrowser.rowField('title', 'unique')).toHaveText('unique: one value per row');
  await expect(tableBrowser.rowField('title', 'value')).toHaveAttribute('readonly', '');
  await rowDetail.setText('status', 'done');
  await tableBrowser.expectPending(12);

  await tableBrowser.review();
  const statements = await editsReview.statementTexts();
  expect(statements).toHaveLength(12);
  for (const statement of statements) expect(statement).toMatch(/^UPDATE .*suite_tasks.*status.*WHERE .*id/);
  await editsReview.commit();
  await expect(tableBrowser.pending).toBeHidden();
  // count(*) is a bigint on Postgres: compare as text.
  const counts = await querySql(
    core,
    connectionId,
    'SELECT status, count(*) FROM suite_tasks GROUP BY status ORDER BY status',
  );
  expect(counts.map((row) => row.map(String))).toEqual([
    ['done', '12'],
    ['open', '3'],
  ]);
}

test(
  'bulk edit 12 selected rows in row detail and commit, on SQLite',
  { tag: ['@DATA-14'] },
  async ({ page, core, pick }) => {
    const connection = await sqliteConnection(core, pick, { name: 'shop' });
    await runSql(core, connection.id, TASKS.sqlite);
    await reloadApp(page);
    await openSaved(page, 'shop');
    await bulkEditTasks(page, core, connection.id);
  },
);

test.describe('bulk edit on Postgres', () => {
  test.use({ requires: ['postgres'] });

  test(
    'bulk edit 12 selected rows in row detail and commit',
    { tag: ['@DATA-14'] },
    async ({ page, core, databases }) => {
      const db = await databases.create('postgres');
      await runSql(core, db.connection.id, TASKS.postgres);
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      await bulkEditTasks(page, core, db.connection.id);
    },
  );
});

/** Puts `text` on the (recorded) clipboard, as a copy from a spreadsheet would. */
async function copyText(page: Page, text: string): Promise<void> {
  await recordClipboard(page);
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
}

test(
  'paste 25 rows as new rows on SQLite: the database assigns the keys',
  { tag: ['@DATA-15'] },
  async ({ page, core, pick }) => {
    const connection = await openNumbers(page, core, pick);
    const { tableBrowser, grid, editsReview, pasteRows } = pagesFor(page);
    // No header, one column fewer than the grid: id (the rowid) is left to the database.
    const lines = Array.from({ length: 25 }, (_, i) => `${i % 7}\tpasted ${i + 1}\tnew`);
    await copyText(page, `${lines.join('\n')}\n`);
    await pasteRows.open(grid.viewport);
    await expect(pasteRows.title).toHaveText('Paste 25 rows into suite_numbers');
    await expect(pasteRows.mapping(0)).toHaveValue('n');
    await expect(pasteRows.add).toHaveText('Add 25 rows');
    await pasteRows.accept();
    await tableBrowser.expectPending(25);

    await tableBrowser.review();
    const statements = await editsReview.statementTexts();
    expect(statements).toHaveLength(25);
    for (const statement of statements) {
      expect(statement).toMatch(/^INSERT INTO .*suite_numbers/);
      expect(statement).not.toMatch(/"id"/);
    }
    await editsReview.commit();
    await expect(tableBrowser.pending).toBeHidden();
    expect(
      await querySql(
        core,
        connection.id,
        "SELECT count(*), min(id), max(id) FROM suite_numbers WHERE label LIKE 'pasted %'",
      ),
    ).toEqual([[25, 2501, 2525]]);
  },
);

test.describe('paste as new rows on MySQL', () => {
  test.use({ requires: ['mysql'] });

  test(
    'paste 25 rows with a header as new rows: AUTO_INCREMENT assigns the keys',
    { tag: ['@DATA-15'] },
    async ({ page, core, databases }) => {
      const db = await databases.create('mysql');
      await runSql(
        core,
        db.connection.id,
        `CREATE TABLE suite_items (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(100) NOT NULL,
           qty INT NOT NULL DEFAULT 0);
         INSERT INTO suite_items (name, qty) VALUES ('first', 1), ('second', 2)`,
      );
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      const { explorer, tableBrowser, grid, editsReview, pasteRows } = pagesFor(page);
      await explorer.open('suite_items');
      await tableBrowser.expectOpen();
      await grid.waitForRows();
      const lines = Array.from({ length: 25 }, (_, i) => `Item ${i + 1}\t${i}`);
      await copyText(page, ['name\tqty', ...lines].join('\n'));
      await pasteRows.open(grid.viewport);
      await expect(pasteRows.title).toHaveText('Paste 25 rows into suite_items');
      await expect(pasteRows.mapping(0)).toHaveValue('name');
      await expect(pasteRows.mapping(1)).toHaveValue('qty');
      await pasteRows.accept();
      await tableBrowser.expectPending(25);
      await tableBrowser.review();
      expect(await editsReview.statementTexts()).toHaveLength(25);
      await editsReview.commit();
      await expect(tableBrowser.pending).toBeHidden();
      const keys = await querySql(
        core,
        db.connection.id,
        "SELECT count(*), min(id), max(id) FROM suite_items WHERE name LIKE 'Item %'",
      );
      expect(keys.map((row) => row.map(String))).toEqual([['25', '3', '27']]);
    },
  );
});

test(
  'copy the selection as TSV, CSV, JSON, Markdown or SQL INSERT, with or without headers',
  { tag: ['@DATA-9'] },
  async ({ page, core, pick }) => {
    const connection = await sqliteConnection(core, pick, { name: 'shop' });
    await loadFixture(core, connection.id, 'sqlite');
    await reloadApp(page);
    await openSaved(page, 'shop');
    const { explorer, grid } = pagesFor(page);
    await explorer.open('suite_customers');
    await grid.waitForRows();
    const copied = await recordClipboard(page);
    const last = async (): Promise<string> => (await copied()).at(-1) ?? '';

    await grid.select(0, 'email');
    await grid.select(1, 'name', ['Shift']);
    await grid.copy();
    await expect.poll(last).toBe('ada@example.com\tAda\ngrace@example.com\tGrace');
    await grid.menu(0, 'email', 'grid.copyWithHeaders');
    await expect.poll(last).toMatch(/^email\tname\n/);
    await grid.select(0, 'email');
    await grid.select(1, 'name', ['Shift']);
    await grid.submenu(0, 'email', 'Copy as', 'grid.copyAs.csv');
    await expect.poll(last).toContain('ada@example.com,Ada');
    await grid.submenu(0, 'email', 'Copy as', 'grid.copyAs.json');
    // Until the JSON copy lands, the last copy is still the CSV: keep polling instead of failing on its parse error.
    const lastJson = async (): Promise<unknown> => {
      try {
        return JSON.parse(await last()) as unknown;
      } catch {
        return null;
      }
    };
    await expect.poll(lastJson).toEqual([
      { email: 'ada@example.com', name: 'Ada' },
      { email: 'grace@example.com', name: 'Grace' },
    ]);
    await grid.submenu(0, 'email', 'Copy as', 'grid.copyAs.markdown');
    await expect.poll(last).toMatch(/\| email +\| name +\|/);
    await grid.submenu(0, 'email', 'Copy as', 'grid.copyAs.sqlInsert');
    await expect.poll(last).toMatch(/INSERT INTO .*suite_customers.*'ada@example\.com'/);
  },
);

test(
  'values are shown faithfully on SQLite: NULL is not empty, big integers are exact, huge values render',
  { tag: ['@DATA-10'] },
  async ({ page, core, pick }) => {
    const connection = await sqliteConnection(core, pick, { name: 'values' });
    await runSql(
      core,
      connection.id,
      // The huge text goes last: its column takes the widest width a column may have, and columns past the
      // viewport's edge aren't rendered.
      `CREATE TABLE suite_values (id INTEGER PRIMARY KEY, big INTEGER, blob BLOB, at TEXT, t TEXT);
       INSERT INTO suite_values VALUES
         (1, 9223372036854775807, x'00ff10', '2026-03-29 02:30:00', NULL),
         (2, -9007199254740993, NULL, '2026-03-29T02:30:00+05:00', ''),
         (3, 0, NULL, NULL, 'NULL'),
         (4, 1, NULL, NULL, printf('%.*c', 2000000, 'x'))`,
    );
    await reloadApp(page);
    await openSaved(page, 'values');
    const { explorer, grid, tableBrowser } = pagesFor(page);
    await explorer.open('suite_values');
    await tableBrowser.expectOpen();
    await grid.waitForRows();
    expect(await grid.isNull(0, 't')).toBe(true);
    expect(await grid.isNull(1, 't')).toBe(false);
    expect(await grid.cellText(1, 't')).not.toBe('NULL');
    expect(await grid.isNull(2, 't')).toBe(false);
    expect(await grid.cellText(0, 'big')).toBe('9223372036854775807');
    expect(await grid.cellText(1, 'big')).toBe('-9007199254740993');
    expect(await grid.cellText(0, 'at')).toBe('2026-03-29 02:30:00');
    expect(await grid.cellText(1, 'at')).toBe('2026-03-29T02:30:00+05:00');
    expect(await grid.cellText(0, 'blob')).toMatch(/00ff10|3 B/i);
    // Two million characters render as a bounded cell, and the grid stays usable.
    expect((await grid.cellText(3, 't')).length).toBeLessThan(10_000);
    await grid.select(3, 'id');
  },
);

test.describe('on Postgres', () => {
  test.use({ requires: ['postgres'] });

  test(
    'values are shown faithfully: decimals, dates and times as stored, JSON, arrays and binary',
    { tag: ['@DATA-10'] },
    async ({ page, core, databases }) => {
      const db = await databases.create('postgres');
      // Two narrow tables: the grid renders only the columns in view.
      await runSql(
        core,
        db.connection.id,
        `CREATE TABLE suite_numbers (id int PRIMARY KEY, d numeric, b bigint);
         INSERT INTO suite_numbers VALUES (1, 12345678901234567890.123456789, 9223372036854775807);
         CREATE TABLE suite_times (id int PRIMARY KEY, day date, at timestamp, t time);
         INSERT INTO suite_times VALUES (1, '2026-03-29', '2026-03-29 02:30:00.123456', '23:59:59');
         CREATE TABLE suite_shapes (id int PRIMARY KEY, j jsonb, a int[], bin bytea);
         INSERT INTO suite_shapes VALUES (1, '{"a": [1, 2], "b": null}', '{1,NULL,3}', '\\x00ff10')`,
      );
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      const { explorer, grid } = pagesFor(page);
      await explorer.open('suite_numbers');
      await grid.waitForRows();
      await expect.poll(() => grid.cellText(0, 'd')).toBe('12345678901234567890.123456789');
      expect(await grid.cellText(0, 'b')).toBe('9223372036854775807');
      await explorer.open('suite_times');
      await expect.poll(() => grid.cellText(0, 'day')).toBe('2026-03-29');
      expect(await grid.cellText(0, 'at')).toBe('2026-03-29 02:30:00.123456');
      expect(await grid.cellText(0, 't')).toBe('23:59:59');
      await explorer.open('suite_shapes');
      await expect.poll(() => grid.cellText(0, 'j')).toContain('"a"');
      expect(await grid.cellText(0, 'a')).toBe('{1,NULL,3}');
      expect(await grid.cellText(0, 'bin')).toMatch(/00ff10|3 B/i);
    },
  );

  test(
    'the row detail panel: a form of the active row, a JSON editor, long text, binary saved to a file',
    { tag: ['@DATA-8'] },
    async ({ page, app, core, databases }) => {
      const db = await databases.create('postgres');
      await runSql(
        core,
        db.connection.id,
        `CREATE TABLE suite_docs (id int PRIMARY KEY, doc jsonb, body text, data bytea);
         INSERT INTO suite_docs VALUES (1, '{"name": "Ada", "tags": ["x"]}', repeat('long text ', 5000), '\\xdeadbeef')`,
      );
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      const { explorer, grid, tableBrowser, editsReview } = pagesFor(page);
      await explorer.open('suite_docs');
      await grid.waitForRows();
      await grid.select(0, 'id');
      await tableBrowser.showRowDetail();
      await expect(tableBrowser.rowField('id', 'value')).toHaveValue('1');
      await expect(tableBrowser.rowField('doc', 'value')).toHaveValue(/"name"/);
      await expect(tableBrowser.rowField('body')).toBeVisible();
      await expect(tableBrowser.rowField('data', 'hex')).toContainText(/de ?ad ?be ?ef/);
      await expect(tableBrowser.rowField('data', 'size')).toContainText('4');

      // Save the binary value to a file.
      // Outside the app's data folder: the core refuses that one even for a path the user chose (ROB-99).
      const file = path.join(userFolder(), 'data.bin');
      await stubFileDialogs(app, { save: file });
      await tableBrowser.rowField('data', 'save').click();
      await expect.poll(() => existsSync(file)).toBe(true);
      expect(readFileSync(file).toString('hex')).toBe('deadbeef');

      // Edit the JSON in the panel: it stages like a grid edit.
      await tableBrowser.rowField('doc', 'value').fill('{"name": "Grace"}');
      await tableBrowser.rowField('doc', 'value').blur();
      await expect(tableBrowser.pending).toBeVisible();
      await tableBrowser.review();
      expect((await editsReview.statementTexts()).join('\n')).toContain('Grace');
      await editsReview.commit();
      expect(await querySql(core, db.connection.id, "SELECT doc->>'name' FROM suite_docs")).toEqual([
        ['Grace'],
      ]);
    },
  );
});

test(
  'a table without a primary or unique key is read-only, and the UI says why',
  { tag: ['@DATA-11'] },
  async ({ page, core, pick }) => {
    const connection = await sqliteConnection(core, pick, { name: 'shop' });
    await runSql(
      core,
      connection.id,
      "CREATE TABLE suite_log (at TEXT, message TEXT); INSERT INTO suite_log VALUES ('now', 'hi')",
    );
    await reloadApp(page);
    await openSaved(page, 'shop');
    const { explorer, tableBrowser, grid } = pagesFor(page);
    await explorer.open('suite_log');
    await grid.waitForRows();
    await expect(tableBrowser.banner('noKey')).toBeVisible();
    await expect(tableBrowser.addRowButton()).toBeDisabled();
    await grid.select(0, 'message');
    await page.keyboard.press('Enter');
    await expect(grid.editor).toBeHidden();
  },
);

/** Runs a 1,000,000-row query in a new query tab and waits for the whole count. */
async function millionRows(page: Page, core: CoreClient, pick: PickPaths): Promise<Grid> {
  await sqliteConnection(core, pick, { name: 'million' });
  await reloadApp(page);
  await openSaved(page, 'million');
  const editor = await newQuery(page);
  await editor.type(
    'WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 1000000) SELECT i, i * 2 AS twice FROM s',
  );
  await editor.run();
  const { shell } = pagesFor(page);
  const results = shell.resultGrid();
  await results.waitForRows();
  await expect(shell.resultCount()).toContainText('1,000,000', { timeout: 120_000 });
  return results;
}

test(
  'a 1,000,000-row result streams in and stays virtualized while it scrolls',
  { tag: ['@DATA-1', '@SQL-5'] },
  async ({ page, core, pick }) => {
    const results = await millionRows(page, core, pick);
    expect(await results.renderedRows()).toBeLessThan(300);
    // Halfway down: the rows there render, with their own values, and still only a window of them.
    await results.viewport.evaluate((el) => el.scrollTo({ top: el.scrollHeight / 2 }));
    await expect.poll(async () => (await results.visibleRowIndexes())[0] ?? 0).toBeGreaterThan(100_000);
    const index = (await results.visibleRowIndexes())[5] ?? 0;
    await expect.poll(() => results.cellText(index, 'i')).toBe(String(index + 1));
    expect(await results.renderedRows()).toBeLessThan(300);
  },
);

// Past the browser's maximum element height the grid scrolls through a capped, scaled canvas (#69).
test('a 1,000,000-row result scrolls to its last row', { tag: ['@DATA-1'] }, async ({ page, core, pick }) => {
  const results = await millionRows(page, core, pick);
  await results.select(0, 'i');
  await results.toLastRow();
  await expect(results.row(999_999)).toBeVisible({ timeout: 10_000 });
  expect(await results.cellText(999_999, 'i')).toBe('1000000');
});
