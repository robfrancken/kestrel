import type { Page } from 'playwright';

import {
  blur,
  clickInGrid,
  LOCAL_SQLITE,
  nudgeClock,
  openProdEu,
  openTable,
  press,
  runCommand,
  showOpenAnything,
  typeInto,
  type Scene,
} from './harness.ts';

// The database applet's data grid, SQL editor, SQL files, history, structure and transfers (database/data-grid.md,
// database/sql-editor.md, database/sql-files.md, database/history.md, database/structure.md and
// database/import-export-backup.md).

/** Where the mock keeps the `files` scenario's SQL files; editing it is a change made "outside" the app. */
const SQL_FILES_KEY = 'suite.mock.v1.files.sqlFiles';
const ORDERS_SQL = '/mock/project/queries/orders.sql';

type AppWindow = Window & {
  __docs: { shell: { commands: { execute(id: string, args?: unknown): Promise<unknown> } } };
};

/** Opens local.sqlite from Open Anything (no prompts: it's a local file). */
async function openLocal(page: Page): Promise<void> {
  await showOpenAnything(page);
  await page.keyboard.type('local.sqlite');
  await page.getByTestId(`openAnything.item.connection.${LOCAL_SQLITE}`).click();
  await page.getByTestId('explorer.header.name').waitFor();
}

/** Opens a table of local.sqlite with the sidebar hidden, so the grid and its status line have the window. */
async function openLocalTable(page: Page, name: string): Promise<void> {
  await openLocal(page);
  await openTable(page, 'main', name);
  await page.keyboard.press('ControlOrMeta+B');
  await page.getByTestId('explorer.header.name').waitFor({ state: 'hidden' });
}

const cell = (page: Page, row: number, column: string) =>
  page.locator(`[data-row="${row}"] [role="gridcell"][data-column="${column}"]`).first();

/** Types a new value into a cell: select it, Enter, select all, type, Enter. */
async function editCell(page: Page, row: number, column: string, text: string): Promise<void> {
  await clickInGrid(cell(page, row, column));
  await page.keyboard.press('Enter');
  await page.getByTestId('grid.editor.input').waitFor();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
}

/** Selects whole rows with the row numbers: a click on the first, a Shift-click on the last. */
async function selectRows(page: Page, first: number, last: number): Promise<void> {
  await clickInGrid(page.locator(`[data-row="${first}"] [data-testid="grid.gutter"]`));
  if (last !== first)
    await clickInGrid(page.locator(`[data-row="${last}"] [data-testid="grid.gutter"]`), {
      modifiers: ['Shift'],
    });
}

/** Stages two edits and a delete in the open table: three changes waiting for review. */
async function stageEdits(page: Page): Promise<void> {
  await editCell(page, 1, 'total', '1850.00');
  await editCell(page, 3, 'shipped_on', '2026-10-14');
  await selectRows(page, 5, 5);
  await page.getByTestId('tableBrowser.toolbar.delete').click();
  await page.getByTestId('tableBrowser.toolbar.pending').getByText('3 changes').waitFor();
}

/** Clicks a column header until the status line's SQL sorts by it in that direction. */
async function sortBy(page: Page, column: string, direction: 'ASC' | 'DESC'): Promise<void> {
  const sql = page.getByTestId('tableBrowser.status.sql');
  const sorted = new RegExp(`ORDER BY "${column}" ${direction}`);
  for (let clicks = 0; clicks < 3; clicks++) {
    if (sorted.test((await sql.getAttribute('title')) ?? '')) return;
    await page.getByTestId('grid.header.cell').filter({ hasText: column }).first().click();
    await page.waitForTimeout(300);
  }
  await page.waitForFunction(
    ([testId, pattern]) =>
      new RegExp(pattern).test(
        document.querySelector(`[data-testid="${testId}"]`)?.getAttribute('title') ?? '',
      ),
    ['tableBrowser.status.sql', sorted.source] as const,
  );
}

/** Opens a query tab with this SQL (the command Open in new query tab runs) and waits for its editor. */
async function newQuery(page: Page, sql: string): Promise<void> {
  void page.evaluate(
    (text) => (window as unknown as AppWindow).__docs.shell.commands.execute('query.newTab', { sql: text }),
    sql,
  );
  await page.locator('[data-testid="query.editor"] .cm-content').waitFor();
}

async function focusEditorAt(page: Page, position: 'start' | 'end'): Promise<void> {
  await page.locator('[data-testid="query.editor"] .cm-content').click();
  await page.keyboard.press(position === 'end' ? 'ControlOrMeta+End' : 'ControlOrMeta+Home');
}

const resultTabs = (page: Page) =>
  page.locator('[data-testid^="query.results.tab."]:not([data-testid$=".messages"])');

/** Opens a SQL file of the `files` scenario: in a browser, Open asks for the path in a prompt. */
async function openSqlFile(page: Page, path: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+O');
  await page.getByTestId('shell.dialog.input').fill(path);
  await press(page, 'shell.dialog.confirm');
  await page.getByTestId('query.file.bar.format').waitFor();
}

/** Waits for the toast that just appeared to time out, so it doesn't cover the screen. */
async function waitOutToast(page: Page): Promise<void> {
  const toast = page.locator('[data-sonner-toast]').first();
  await toast.waitFor();
  await toast.waitFor({ state: 'detached', timeout: 30_000 });
}

/** Puts `text` on the clipboard, as a copy from a spreadsheet would. */
async function copyToClipboard(page: Page, text: string): Promise<void> {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
}

/** Opens a query tab and its Save query dialog (⌘S), named and filed in the Reports folder. */
async function saveQueryDialog(page: Page): Promise<void> {
  await newQuery(page, "SELECT * FROM orders\nWHERE status = 'paid'\nORDER BY ordered_at DESC\nLIMIT 100;\n");
  await focusEditorAt(page, 'end');
  await page.keyboard.press('ControlOrMeta+S');
  await page.getByTestId('saved-queries.save').waitFor();
  await page.getByTestId('saved-queries.save.folder').selectOption({ index: 1 });
  await typeInto(page, 'saved-queries.save.name', 'Paid orders, newest first');
}

/** Opens prod-eu's customers structure from the object tree's menu. */
async function openStructure(page: Page): Promise<void> {
  await openProdEu(page);
  await page.getByTestId('explorer.node.table.public.customers').click();
  await page.keyboard.press('Shift+F10');
  await page.getByTestId('explorer.menu.item.structure.open').click();
  await page.getByTestId('structure.column.email').waitFor();
}

/** Stages three changes in the open structure tab: rename phone, drop preferences, add nickname (text). */
async function stageStructureChanges(page: Page): Promise<void> {
  await page.getByTestId('structure.column.phone.name').fill('mobile');
  await page.getByTestId('structure.column.preferences.drop').click();
  await page.getByTestId('structure.columns.add').click();
  await page.getByTestId('structure.column.new1.name').fill('nickname');
  await page.getByTestId('structure.column.new1.type.base').focus();
  await page.keyboard.type('text');
  await page.getByTestId('structure.pending.item').nth(2).waitFor();
  // Dropping a column scrolls the columns sideways to its button: back to the start, where the markers are.
  await page.getByTestId('structure.columns').evaluate((element) => {
    for (const node of [element, ...element.querySelectorAll('*')]) node.scrollLeft = 0;
    for (let node = element.parentElement; node; node = node.parentElement) node.scrollLeft = 0;
  });
}

export const SCENES: Scene[] = [
  // database/data-grid.md
  {
    name: 'table-browser',
    settings: { 'grid.pageSize': 100 },
    async run(page) {
      await openLocalTable(page, 'orders');
      await page.getByTestId('grid.viewport').focus();
      await page.keyboard.press('ControlOrMeta+F');
      await press(page, 'tableBrowser.filters.add');
      const column = page.locator('[data-testid^="tableBrowser.filters.column."]').first();
      await column.selectOption('total');
      await page.locator('[data-testid^="tableBrowser.filters.operator."]').first().selectOption('gte');
      const value = page.locator('[data-testid^="tableBrowser.filters.value."]').first();
      await value.fill('1000');
      await value.press('Enter');
      await page.waitForFunction(() =>
        /WHERE/.test(
          document.querySelector('[data-testid="tableBrowser.status.sql"]')?.getAttribute('title') ?? '',
        ),
      );
      await sortBy(page, 'total', 'DESC');
    },
  },
  {
    name: 'table-edit',
    lightOnly: true,
    async run(page) {
      await openLocalTable(page, 'orders');
      await stageEdits(page);
      await clickInGrid(cell(page, 8, 'status'));
    },
  },
  {
    name: 'table-review',
    lightOnly: true,
    async run(page) {
      await openLocalTable(page, 'orders');
      await stageEdits(page);
      await page.getByTestId('grid.viewport').focus();
      await page.keyboard.press('ControlOrMeta+S');
      await page.getByTestId('edits.review.change').first().waitFor();
      await page.getByTestId('edits.review.sqlFold.toggle').click();
      await page.getByTestId('edits.review.sql').getByText('DELETE').first().waitFor();
    },
  },
  {
    name: 'fk-picker',
    lightOnly: true,
    async run(page) {
      await openLocalTable(page, 'orders');
      await clickInGrid(cell(page, 2, 'customer_id'));
      await page.keyboard.press('Enter');
      await page.getByTestId('foreignKeys.picker.input').waitFor();
      await page.keyboard.press('ControlOrMeta+A');
      await page.keyboard.type('mar');
      await page.getByTestId('foreignKeys.picker.option.3').waitFor();
      await page.keyboard.press('ArrowDown');
    },
  },
  {
    name: 'bulk-edit',
    lightOnly: true,
    async run(page) {
      await openLocalTable(page, 'orders');
      await selectRows(page, 0, 2);
      await page.keyboard.press('Shift+F10');
      await page.locator('[data-testid="grid.menu"] [data-id="row.bulkEdit"]').click();
      await page.getByTestId('rowDetail.bulk.count').getByText('Editing 3 rows').waitFor();
      const shipped = page.getByTestId('rowDetail.field.shipped_on.value');
      await shipped.fill('2026-10-14');
      await shipped.press('Tab');
      await shipped.focus();
      await page.getByTestId('tableBrowser.toolbar.pending').getByText('3 changes').waitFor();
    },
  },
  {
    name: 'paste-rows',
    lightOnly: true,
    async run(page) {
      await openLocalTable(page, 'customers');
      const lines = [
        'Aroha Ngata\taroha@example.com\t120',
        'Ben Carter\tben.carter@example.com\t0',
        'Chloé Martin\tchloe@example.com\t45',
        'Dev Patel\tdev.patel@example.com\t310',
        'Elif Kaya\telif@example.com\tlots',
        'Finn Murphy\tfinn@example.com\t75',
      ];
      await copyToClipboard(page, ['full_name\temail\tloyalty_points', ...lines].join('\n') + '\n');
      // Into the grid afresh, so the table tab hears the focus come in and ⇧⌘V applies.
      await blur(page);
      await nudgeClock(page);
      await page.getByTestId('grid.viewport').focus();
      await page.keyboard.press('ControlOrMeta+Shift+V');
      await page.getByTestId('edits.pasteRows.add').waitFor();
    },
  },
  {
    name: 'row-detail',
    lightOnly: true,
    async run(page) {
      await openLocalTable(page, 'customers');
      await clickInGrid(cell(page, 0, 'full_name'));
      await page.keyboard.press(' ');
      await page.getByTestId('rowDetail.panel').waitFor();
      const count = page.locator('[data-testid^="rowDetail.referencedBy."][data-testid$=".count"]').first();
      await count.click();
      await page
        .locator('[data-testid^="rowDetail.referencedBy."][data-testid$=".result"]')
        .first()
        .waitFor();
      await clickInGrid(cell(page, 0, 'full_name'));
    },
  },

  // database/sql-editor.md
  {
    name: 'query-results',
    lightOnly: true,
    async run(page) {
      await openProdEu(page);
      await newQuery(
        page,
        'SELECT id, email, full_name, loyalty_points\nFROM customers\nLIMIT 100;\n\nSELECT * FROM orders LIMIT 50;\n',
      );
      await focusEditorAt(page, 'start');
      await page.keyboard.press('ControlOrMeta+Shift+Enter');
      await resultTabs(page).nth(1).waitFor();
      await page.getByTestId('query.results.summary').getByText('Finished').waitFor();
      await resultTabs(page).first().click();
      await page.getByTestId('grid.cell').first().waitFor();
    },
  },
  {
    name: 'query-error',
    lightOnly: true,
    async run(page) {
      await openProdEu(page);
      await newQuery(
        page,
        'SELECT count(*) FROM orders;\n\nSELECT full_name, email\nFROM custmers\nLIMIT 20;\n',
      );
      await focusEditorAt(page, 'start');
      await page.keyboard.press('ControlOrMeta+Shift+Enter');
      await page.getByTestId('query.results.summary').getByText('Finished with errors').waitFor();
      await page.getByTestId('query.results.tab.messages').click();
      await page.getByRole('button', { name: 'Jump to error' }).waitFor();
    },
  },
  {
    name: 'query-autocomplete',
    async run(page) {
      await openProdEu(page);
      await newQuery(page, 'SELECT o.id, o.total\nFROM orders o\nWHERE o.');
      await focusEditorAt(page, 'end');
      await page.keyboard.type('st');
      await page.locator('.cm-tooltip-autocomplete').waitFor();
    },
  },
  {
    name: 'vim-mode',
    lightOnly: true,
    settings: { 'editor.keyBindings': 'vim' },
    async run(page) {
      await openProdEu(page);
      await newQuery(
        page,
        "-- Customers who ordered this month\nSELECT c.id, c.full_name, count(o.id) AS orders\nFROM customers c\nJOIN orders o ON o.customer_id = c.id\nWHERE o.ordered_at >= date_trunc('month', now())\nGROUP BY c.id, c.full_name\nORDER BY orders DESC;\n",
      );
      const status = page.getByTestId('sql-editor.vimStatus');
      await status.getByText('NORMAL').waitFor();
      await focusEditorAt(page, 'start');
      await page.keyboard.press('Escape');
      await page.keyboard.type('jjV2j');
      await status.getByText('VISUAL').waitFor();
    },
  },

  // database/sql-files.md
  {
    name: 'sql-file',
    scenario: 'files',
    async run(page) {
      await openLocal(page);
      await openSqlFile(page, '/mock/project/queries/customers.sql');
      await openSqlFile(page, ORDERS_SQL);
      await focusEditorAt(page, 'start');
      await page.keyboard.press('ControlOrMeta+Enter');
      await page.getByTestId('grid.cell').first().waitFor();
      await focusEditorAt(page, 'end');
      await page.keyboard.type('-- newest first');
      await page
        .locator('[data-testid^="shell.tab."][data-testid$=".modified"]')
        .waitFor({ state: 'attached' });
    },
  },
  {
    name: 'sql-file-changed',
    lightOnly: true,
    scenario: 'files',
    async run(page) {
      await openLocal(page);
      await openSqlFile(page, ORDERS_SQL);
      await focusEditorAt(page, 'end');
      await page.keyboard.type('-- newest first');
      await page.evaluate(
        ([key, path]) => {
          const files = JSON.parse(localStorage.getItem(key) ?? '{}') as Record<
            string,
            Record<string, unknown>
          >;
          files[path] = {
            ...files[path],
            text: "SELECT * FROM orders\nWHERE status = 'paid'\nLIMIT 50;\n",
            modifiedAt: '2026-10-14T09:00:00.000Z',
          };
          localStorage.setItem(key, JSON.stringify(files));
          window.dispatchEvent(new Event('focus'));
        },
        [SQL_FILES_KEY, ORDERS_SQL] as const,
      );
      await page.getByTestId('query.file.banner').waitFor();
    },
  },

  // database/history.md
  {
    name: 'history',
    async run(page) {
      await openProdEu(page);
      await newQuery(page, 'SELECT * FROM customers LIMIT 20;\nSELECT count(*) FROM orders;\n');
      await focusEditorAt(page, 'start');
      await page.keyboard.press('ControlOrMeta+Shift+Enter');
      await resultTabs(page).nth(1).waitFor();
      await page.keyboard.press('ControlOrMeta+Shift+H');
      await page.getByTestId('history.panel').waitFor();
      await page.getByTestId('history.panel').getByText('SELECT count(*) FROM orders').first().waitFor();
    },
  },
  {
    name: 'save-query',
    lightOnly: true,
    async run(page) {
      await openProdEu(page);
      await saveQueryDialog(page);
    },
  },
  {
    name: 'saved-queries',
    lightOnly: true,
    async run(page) {
      await openProdEu(page);
      await saveQueryDialog(page);
      await press(page, 'saved-queries.save.confirm');
      await page.getByTestId('saved-queries.save').waitFor({ state: 'detached' });
      await waitOutToast(page);
      await runCommand(page, 'Show saved queries');
      await page.getByTestId('saved-queries.panel').getByText('Paid orders, newest first').waitFor();
    },
  },
  {
    name: 'console-log',
    lightOnly: true,
    async run(page) {
      await openProdEu(page);
      await openTable(page, 'public', 'orders');
      await newQuery(page, 'SELECT * FROM customers LIMIT 20;');
      await focusEditorAt(page, 'start');
      await page.keyboard.press('ControlOrMeta+Enter');
      await resultTabs(page).first().waitFor();
      await page.keyboard.press('ControlOrMeta+Shift+L');
      await page.getByTestId('console-log.panel').waitFor();
      await page.getByTestId('console-log.entry').first().waitFor();
    },
  },

  // database/structure.md
  {
    name: 'structure',
    async run(page) {
      await openStructure(page);
      await stageStructureChanges(page);
      await page.getByTestId('structure.column.new1.name').click();
    },
  },
  {
    name: 'structure-review',
    lightOnly: true,
    async run(page) {
      await openStructure(page);
      await stageStructureChanges(page);
      await press(page, 'structure.toolbar.review');
      await page.getByTestId('structure.review.statements').getByText('nickname').first().waitFor();
    },
  },

  // database/import-export-backup.md
  {
    name: 'export',
    lightOnly: true,
    async run(page) {
      await openProdEu(page);
      await openTable(page, 'public', 'orders');
      await sortBy(page, 'ordered_at', 'DESC');
      await page.getByTestId('tableBrowser.header.more').click();
      await page.getByTestId('tableBrowser.toolbar.contribution.transfer.export').click();
      await page.getByTestId('transfer.export.dialog').waitFor();
    },
  },
  {
    name: 'import-csv',
    lightOnly: true,
    async run(page) {
      await openProdEu(page);
      await runCommand(page, 'Import CSV');
      await page.getByTestId('transfer.import.dialog').waitFor();
      await typeInto(page, 'transfer.import.file', '/data/people.csv');
      await press(page, 'transfer.import.next');
      await page.getByTestId('transfer.import.sample.row').first().waitFor();
    },
  },
  {
    name: 'backup',
    lightOnly: true,
    async run(page) {
      await openProdEu(page);
      await runCommand(page, 'Back up');
      await page.getByTestId('transfer.backup.dialog').waitFor();
      await page.getByTestId('transfer.tools.pg_dump').waitFor();
      await page.getByTestId('transfer.backup.format').selectOption('custom');
      await typeInto(page, 'transfer.backup.path', '/Users/me/backups/shop.dump');
    },
  },
  {
    name: 'jobs',
    async run(page) {
      await openProdEu(page);
      await openTable(page, 'public', 'orders');
      await page.getByTestId('tableBrowser.header.more').click();
      await page.getByTestId('tableBrowser.toolbar.contribution.transfer.export').click();
      await typeInto(page, 'transfer.export.path', '/Users/me/exports/orders.csv');
      await press(page, 'transfer.export.start');
      await page.getByTestId('transfer.export.dialog').waitFor({ state: 'detached' });
      await runCommand(page, 'Back up');
      await typeInto(page, 'transfer.backup.path', '/Users/me/backups/shop.sql');
      await press(page, 'transfer.backup.start');
      await page.getByTestId('transfer.backup.dialog').waitFor({ state: 'detached' });
      await press(page, 'transfer.jobs.status');
      await page.getByTestId('transfer.jobs.panel').waitFor();
      await page.getByTestId('transfer.jobs.status').waitFor({ state: 'hidden', timeout: 15_000 });
      await page.locator('[data-sonner-toast]').first().waitFor({ state: 'detached', timeout: 30_000 });
    },
  },
];
