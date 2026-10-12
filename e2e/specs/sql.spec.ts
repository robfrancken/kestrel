import path from 'node:path';

import { expect, reloadApp, test } from '../fixtures/app';
import { reconnectingCoreClient } from '../fixtures/core-client';
import { pagesFor } from '../pages';
import { sqliteConnection } from '../seed/connections';
import { loadFixture, runSql } from '../seed/fixtures';
import { closeApp, launchWith, newQuery, openNewWindow, openSaved, openSqlite } from './helpers';

// The SQL editor and query workspace (00 §4 SQL-1…14). SQL-15, editable query results, is WP 3.1's
// e2e/specs/query-edit.spec.ts.

test(
  'query tabs per connection; drafts are saved as you type and survive a crash and a restart',
  { tag: ['@SQL-1', '@APP-2'] },
  async ({ dataDir }) => {
    const appDir = path.join(dataDir, 'app');
    let running = await launchWith(appDir);
    try {
      const core = reconnectingCoreClient(running.page);
      await sqliteConnection(core, dataDir, { name: 'drafts' });
      await reloadApp(running.page);
      await openSaved(running.page, 'drafts');
      const first = await newQuery(running.page);
      await first.type('SELECT 1 AS first_draft');
      const second = await newQuery(running.page);
      await second.type('SELECT 2 AS second_draft');
      const { shell } = pagesFor(running.page);
      await expect(shell.tabs()).toHaveCount(2);
      // Saved continuously: the core has both drafts without anything being run or saved.
      const [firstTab, secondTab] = await shell.tabIds();
      for (const [tabId, text] of [
        [firstTab, 'first_draft'],
        [secondTab, 'second_draft'],
      ] as const)
        await expect
          .poll(async () => (await core.drafts.get({ tabId: tabId ?? '' }))?.content ?? '')
          .toContain(text);
      core.close();
    } finally {
      // A crash, not a quit: nothing gets a chance to flush.
      running.app.process().kill('SIGKILL');
      await closeApp(running.app, 1_000);
    }

    running = await launchWith(appDir, { welcome: false });
    try {
      const { shell } = pagesFor(running.page);
      await expect(shell.tabs()).toHaveCount(2);
      await shell.tabs().first().click();
      await expect.poll(() => shell.queryEditor().text()).toContain('first_draft');
      await shell.tabs().last().click();
      await expect.poll(() => shell.queryEditor().text()).toContain('second_draft');
    } finally {
      await closeApp(running.app);
    }
  },
);

test(
  'syntax highlighting, and autocomplete of keywords, tables and alias-aware columns',
  { tag: ['@SQL-2'] },
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    const editor = await newQuery(page);
    await editor.type('SELECT name FROM ft_customers');
    await expect.poll(() => editor.tokenColor('SELECT')).not.toBe(await editor.tokenColor('ft_customers'));

    await editor.type('SELECT * FROM ft_cu');
    await expect(editor.completions().filter({ hasText: 'ft_customers' })).toBeVisible();
    await page.keyboard.press('Escape');
    await editor.type('SELECT c.em FROM ft_customers c');
    // Put the cursor after "c.em" and ask for completions.
    await editor.cursorTo('start');
    for (let i = 0; i < 'SELECT c.em'.length; i++) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Control+Space');
    await expect(editor.completions().filter({ hasText: 'email' })).toBeVisible();
    await page.keyboard.press('Escape');
    await editor.type('SEL');
    await page.keyboard.press('Control+Space');
    await expect(editor.completions().filter({ hasText: 'SELECT' }).first()).toBeVisible();
  },
);

test.describe('on Postgres', () => {
  test.use({ requires: ['postgres'] });

  test('autocomplete offers functions', { tag: ['@SQL-2'] }, async ({ page, core, databases }) => {
    const db = await databases.create('postgres');
    await runSql(
      core,
      db.connection.id,
      "CREATE FUNCTION ft_double(x int) RETURNS int LANGUAGE sql AS 'SELECT x * 2'",
    );
    await reloadApp(page);
    await openSaved(page, db.connection.name);
    const editor = await newQuery(page);
    await editor.type('SELECT ft_dou');
    await expect(editor.completions().filter({ hasText: 'ft_double' }).first()).toBeVisible();
  });

  test(
    'each tab has its own session, with a database and schema selector and a transaction indicator',
    { tag: ['@SQL-11'] },
    async ({ page, core, databases }) => {
      const db = await databases.create('postgres');
      await loadFixture(core, db.connection.id, 'postgres');
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      const { shell } = pagesFor(page);
      const first = await newQuery(page);
      await expect(shell.queryToolbar('database')).toBeVisible();
      await expect(shell.queryToolbar('schema')).toBeVisible();
      await first.type("SET application_name = 'tab-one'");
      await first.run();
      await expect(shell.querySummary()).toContainText('Finished');
      await first.type('BEGIN');
      await first.run();
      await expect(shell.queryToolbar('transaction')).toHaveText(/Transaction open/);

      const second = await newQuery(page);
      await second.type('SHOW application_name');
      await second.run();
      await expect.poll(() => shell.resultGrid().cellText(0, 'application_name')).not.toBe('tab-one');
      await expect(shell.queryToolbar('transaction')).not.toHaveText(/Transaction open/);

      // Closing the tab with the open transaction asks what to do.
      await shell.tabs().first().click();
      await shell.runCommand('Close tab', 'app.closeTab');
      await expect(page.getByTestId('query.closeTransaction')).toBeVisible();
      await page.getByTestId('query.closeTransaction.rollback').click();
      await expect(shell.tabs()).toHaveCount(1);
    },
  );
});

const SCRIPT =
  'SELECT name FROM ft_customers;\nUPDATE ft_customers SET name = name WHERE id = 1;\nSELECT amount FROM ft_orders;';

// Each run gets a fresh tab: re-running in the same tab hits the bug in the fixme below.
test(
  'run the statement at the cursor, a selection, or everything; a result tab per statement and messages',
  { tag: ['@SQL-3', '@SQL-4'] },
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    const { shell } = pagesFor(page);
    let editor = await newQuery(page);
    await editor.type(SCRIPT);
    await editor.cursorTo('start');
    await editor.run();
    await expect(shell.resultTabs()).toHaveCount(1);
    await expect.poll(() => shell.resultGrid().cellText(0, 'name'), { timeout: 20_000 }).toBe('Ada');

    // The last line, selected.
    editor = await newQuery(page);
    await editor.type(SCRIPT);
    await editor.cursorTo('end');
    await editor.selectLineBackwards();
    await editor.run();
    await expect(shell.resultTabs()).toHaveCount(1);
    await expect.poll(() => shell.resultGrid().cellText(0, 'amount'), { timeout: 20_000 }).toBe('12.5');

    // Everything: two result tabs (the UPDATE returns no rows), and a message per statement.
    editor = await newQuery(page);
    await editor.type(SCRIPT);
    await editor.runAll();
    await expect(shell.querySummary()).toContainText('Finished');
    await expect(shell.resultTabs()).toHaveCount(2);
    const messages = await shell.messages();
    await expect(messages).toHaveCount(3);
    await expect(messages.nth(1)).toContainText('1 row affected');
    await expect(messages.first()).toContainText(/\d+(\.\d+)? ?(ms|s)/);
  },
);

// Intermittent (5 of 6 local runs), so not test.fail(): an expected failure that sometimes passes fails the run.
test.fixme(
  'running again in the same tab shows the new result',
  {
    tag: ['@SQL-3'],
    annotation: {
      type: 'bug',
      description:
        'Re-running in the same query tab: the new run finishes ("Finished · 3 ms") but its result stays at ' +
        '"Streaming… 0 rows" with no rows, in about 5 of 6 runs on macOS against SQLite.',
    },
  },
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    const { shell } = pagesFor(page);
    const editor = await newQuery(page);
    await editor.type(SCRIPT);
    await editor.cursorTo('start');
    await editor.run();
    await expect.poll(() => shell.resultGrid().cellText(0, 'name'), { timeout: 20_000 }).toBe('Ada');
    await editor.cursorTo('end');
    await editor.run();
    await expect.poll(() => shell.resultGrid().cellText(0, 'amount'), { timeout: 20_000 }).toBe('12.5');
  },
);

test(
  'results stream in with a live count and elapsed time, and a running query can be cancelled',
  { tag: ['@SQL-5'] },
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    const { shell } = pagesFor(page);
    const editor = await newQuery(page);
    // Slow enough to cancel: 50,000,000 rows of recursion.
    await editor.type(
      'WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 50000000) SELECT i FROM s',
    );
    await editor.run();
    await expect(shell.queryProgress()).toBeVisible();
    await expect(shell.queryProgress()).toContainText(/rows/);
    await expect(page.getByTestId('query.results.elapsed').filter({ visible: true })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+.');
    await expect(shell.querySummary()).toContainText('Cancelled', { timeout: 30_000 });
    await expect(shell.resultCount()).not.toContainText('50,000,000');
  },
);

test(
  'errors show the database message and mark the position in the editor',
  { tag: ['@SQL-6'] },
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    const { shell } = pagesFor(page);
    const editor = await newQuery(page);
    // SQLite reports a place for syntax errors (`near "ft_customers": syntax error`).
    await editor.type('SELECT 1;\nSELECT name FORM ft_customers;');
    await editor.runAll();
    await expect((await shell.messages()).nth(1)).toContainText(/near "ft_customers": syntax error/);
    await editor.expectErrorMarker();
    await expect(editor.errorMarkers().first()).toHaveText(/ft_customers/);
  },
);

test(
  'history records every statement run; it can be searched, filtered by connection and reopened',
  { tag: ['@SQL-7'] },
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    const { shell } = pagesFor(page);
    const editor = await newQuery(page);
    await editor.type(
      'SELECT email AS e2e_first FROM ft_customers;\nSELECT amount AS e2e_second FROM ft_orders;',
    );
    await editor.runAll();
    await expect(shell.querySummary()).toContainText('Finished');

    await shell.openHistory();
    await expect(shell.historyEntries('e2e_first')).toHaveCount(1);
    await expect(shell.historyEntries('e2e_second')).toHaveCount(1);
    await shell.historySearch().fill('e2e_second');
    await expect(shell.historyEntries('e2e_first')).toHaveCount(0);
    await expect(shell.historyEntries('e2e_second')).toHaveCount(1);
    await shell.historySearch().fill('');
    await expect(shell.historyConnectionFilter()).toBeVisible();
    const before = await shell.tabs().count();
    await shell.reopenHistory('e2e_second');
    await expect(shell.tabs()).toHaveCount(before + 1);
    await expect
      .poll(() => shell.queryEditor().text())
      .toContain('SELECT amount AS e2e_second FROM ft_orders');
  },
);

test(
  'saved queries in folders, global or tied to a connection',
  { tag: ['@SQL-8'] },
  async ({ page, core, dataDir }) => {
    const folder = await core.savedQueries.saveFolder({
      folder: { name: 'Reports', parentId: null, order: 0 },
    });
    const connection = await openSqlite(page, core, dataDir);
    const { shell } = pagesFor(page);
    const editor = await newQuery(page);
    await editor.type('SELECT count(*) FROM ft_orders');
    await shell.saveQuery('Order count', { folder: 'Reports', scope: 'connection' });
    const second = await newQuery(page);
    await second.type('SELECT 1');
    await shell.saveQuery('Anywhere', { scope: 'global' });

    const { queries } = await core.savedQueries.list();
    expect(queries.find((q) => q.name === 'Order count')).toMatchObject({
      folderId: folder.id,
      connectionId: connection.id,
    });
    expect(queries.find((q) => q.name === 'Anywhere')).toMatchObject({ folderId: null, connectionId: null });
    await shell.openSavedQueries();
    await expect(shell.savedItem('Reports')).toBeVisible();
    await expect(shell.savedItem('Order count')).toBeVisible();
    await expect(shell.savedItem('Anywhere')).toBeVisible();
  },
);

test(
  'format SQL for the dialect, and text EXPLAIN of the current statement',
  { tag: ['@SQL-9', '@SQL-13'] },
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    const { shell } = pagesFor(page);
    const editor = await newQuery(page);
    await editor.type('select id, email from ft_customers where id < 3');
    await page.keyboard.press('Shift+Alt+F');
    await expect.poll(() => editor.text()).toMatch(/SELECT\s+id,\s+email\s+FROM\s+ft_customers\s+WHERE/);
    await expect.poll(() => editor.text()).toContain('\n');

    await page.keyboard.press('ControlOrMeta+Alt+E');
    await expect(shell.resultTabs().first()).toContainText(/EXPLAIN/i);
    await expect(shell.resultGrid().viewport).toBeVisible();
  },
);

test(
  'editor basics: find and replace, multiple cursors, comment toggle',
  { tag: ['@SQL-10'] },
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    const editor = await newQuery(page);
    await editor.type('SELECT name FROM ft_customers WHERE name = name');

    // Comment toggle.
    await page.keyboard.press('ControlOrMeta+/');
    await expect.poll(() => editor.text()).toMatch(/^-- SELECT/);
    await page.keyboard.press('ControlOrMeta+/');
    await expect.poll(() => editor.text()).toMatch(/^SELECT/);

    // Multiple cursors: select the first "name", add the next occurrence, type over both.
    await editor.cursorTo('start');
    for (let i = 0; i < 'SELECT '.length; i++) await page.keyboard.press('ArrowRight');
    for (let i = 0; i < 'name'.length; i++) await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('ControlOrMeta+D');
    await page.keyboard.type('email');
    await expect.poll(() => editor.text()).toBe('SELECT email FROM ft_customers WHERE email = name');

    // Find and replace.
    await editor.replaceAll('ft_customers', 'ft_orders');
    await expect.poll(() => editor.text()).toContain('FROM ft_orders');
  },
);

test(
  'shortcuts are configurable: Run rebound in the keymap runs with the new keys',
  { tag: ['@SQL-10', '@APP-4'] },
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    const { shell, settings } = pagesFor(page);
    await settings.open();
    await settings.rebind('query.run', 'ControlOrMeta+Alt+R');
    await expect
      .poll(async () => JSON.stringify((await core.settings.get())['keymap.overrides']))
      .toContain('query.run');
    await settings.close();
    const editor = await newQuery(page);
    await editor.type('SELECT 42 AS answer');
    await page.keyboard.press('ControlOrMeta+Alt+R');
    await expect.poll(() => shell.resultGrid().cellText(0, 'answer')).toBe('42');
  },
);

test(
  'the console log shows the statements the app sends: editor SQL and GUI edits',
  { tag: ['@SQL-12'] },
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    const { shell, explorer, grid, tableBrowser, editsReview } = pagesFor(page);
    await shell.openConsoleLog();
    const editor = await newQuery(page);
    await editor.type('SELECT 7 AS seven');
    await editor.run();
    await expect(shell.consoleEntries('SELECT 7 AS seven')).toHaveCount(1);

    await explorer.open('ft_customers');
    await grid.waitForRows();
    await grid.edit(0, 'name', 'Ada K.');
    await tableBrowser.review();
    await editsReview.commit();
    await expect(shell.consoleEntries(/UPDATE .*ft_customers/).first()).toBeVisible();
    // The table browser's own page query is there too.
    await expect(shell.consoleEntries(/SELECT .*FROM "ft_customers"/).first()).toBeVisible();
  },
);

test.fail(
  'the console log shows the introspection queries themselves',
  {
    tag: ['@SQL-12'],
    annotation: {
      type: 'bug',
      description:
        'Known gap at C2 (docs/checkpoints/c2.md): introspection shows one "-- <label>" line per call instead of its SQL, and database or ' +
        'schema switches are not logged (packages/core/src/runtime/managed-session.ts).',
    },
  },
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    const { shell } = pagesFor(page);
    await shell.openConsoleLog();
    await shell.runCommand('Refresh', 'explorer.refresh');
    // The explorer's introspection is logged…
    await expect(shell.consoleEntries(/Objects in main/).first()).toBeVisible();
    // …as its SQL, not as a "-- Objects in main" placeholder.
    // (An entry's text ends with its SQL; the placeholder is the whole of it.)
    await expect(shell.consoleEntries(/-- Objects in main$/)).toHaveCount(0, { timeout: 2_000 });
  },
);

test(
  'query results are sorted locally and filtered with a quick text filter',
  { tag: ['@SQL-14', '@DATA-3'] },
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    const { shell } = pagesFor(page);
    const editor = await newQuery(page);
    await editor.type('SELECT id, name FROM ft_customers');
    await editor.run();
    const results = shell.resultGrid();
    await results.waitForRows();
    await results.sortBy('name');
    await results.sortBy('name');
    await expect.poll(() => results.cellText(0, 'name')).toBe('Linus');
    await shell.resultFilter().fill('grace');
    await expect.poll(() => results.cellText(0, 'name')).toBe('Grace');
    await expect(results.row(1)).toHaveCount(0);
  },
);

test('SQLite autocomplete offers functions', { tag: ['@SQL-2'] }, async ({ page, core, dataDir }) => {
  await openSqlite(page, core, dataDir);
  const editor = await newQuery(page);
  await editor.type('SELECT lowe');
  await expect(
    editor
      .completions()
      .filter({ hasText: /^lower/ })
      .first(),
  ).toBeVisible();
});

test.describe('a second window', () => {
  test('has its own query tabs', { tag: ['@SQL-1'] }, async ({ page, app, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    await newQuery(page);
    const second = await openNewWindow(app);
    await expect(pagesFor(second).shell.tabs()).toHaveCount(0);
    await expect(pagesFor(page).shell.tabs()).toHaveCount(1);
  });
});
