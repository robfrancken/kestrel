import { existsSync } from 'node:fs';
import path from 'node:path';

import { expect, reloadApp, test } from '../fixtures/app';
import { Editor, Grid, pagesFor } from '../pages';
import {
  databaseEndpoint,
  draft,
  saveConnection,
  sqliteConnection,
  sshPostgresConnection,
} from '../seed/connections';
import { loadFixture, querySql, runSql } from '../seed/fixtures';
import { stubFileDialogs, userFolder } from '../specs/helpers';

// Every page object against the real app, at least once (WP 2.9 acceptance criterion 4).

test('welcome, the connection form and the confirmation dialog: create, then delete, a SQLite connection', async ({
  page,
  app,
}) => {
  const { welcome, confirm } = pagesFor(page);
  const form = await welcome.newConnection();
  await form.engine('sqlite');
  await form.name('shop');
  const file = path.join(userFolder(), 'shop.sqlite');
  await stubFileDialogs(app, { save: file });
  await form.chooseFile('field.file', file, 'new');
  await form.showAdvanced();
  await expect(form.field('options.create')).toHaveAttribute('aria-checked', 'true');
  // #962: Test leaves a new file alone, and Save makes it.
  await form.testNewFile();
  expect(existsSync(file)).toBe(false);
  await form.save();
  expect(existsSync(file)).toBe(true);
  await expect(welcome.connection('shop')).toBeVisible();

  await welcome.deleteConnection('shop');
  await expect(confirm.root).toContainText('shop');
  await confirm.confirm();
  await expect(welcome.connection('shop')).toHaveCount(0);
});

test('explorer, Open Anything, tabs and the read-only editor', async ({ page, core, pick }) => {
  const { welcome, explorer, openAnything, shell, editor, tableBrowser } = pagesFor(page);
  const connection = await sqliteConnection(core, pick, { name: 'shop' });
  await loadFixture(core, connection.id, 'sqlite');
  await reloadApp(page);

  await welcome.connect('shop');
  await explorer.expectConnected('shop');
  // A table's default action opens its data in the table browser (WP 2.2).
  await explorer.open('suite_customers');
  await expect(shell.activeTab()).toContainText('suite_customers');
  await tableBrowser.expectOpen();

  await openAnything.choose('suite_orders');
  await expect(shell.activeTab()).toContainText('suite_orders');
  await expect(shell.tabs()).toHaveCount(2);
  await shell.activateTab(/suite_customers/);
  await shell.closeTab(/suite_customers/);
  await expect(shell.tabs()).toHaveCount(1);

  // The read-only editor: the DDL tab, from the explorer's own command.
  await explorer.menu('suite_customers', 'explorer.showDdl');
  await expect(shell.tabs()).toHaveCount(2);
  await expect.poll(() => editor.text()).toContain('CREATE TABLE');
});

test('shell: the palette, the sidebar and the status bar', async ({ page, core, pick }) => {
  const { shell, welcome, explorer } = pagesFor(page);
  const dark = () => page.evaluate(() => document.documentElement.classList.contains('dark'));
  const before = await dark();
  await shell.runCommand('Toggle theme');
  await expect.poll(dark).toBe(!before);

  const connection = await sqliteConnection(core, pick, { name: 'sidebar' });
  await reloadApp(page);
  await welcome.connect(connection.name);
  await explorer.expectConnected('sidebar');
  await expect(shell.sidebarPanel('explorer.tree')).toBeVisible();
  await expect(shell.statusBar).toBeVisible();
  await expect(shell.statusBar.getByTestId('safety.status.trigger')).toBeVisible();
  await shell.toggleSidebar();
  await expect(shell.sidebar).toBeHidden();
  await shell.toggleSidebar();
  await expect(shell.sidebar).toBeVisible();
});

test('settings: change a value and see the core store it', async ({ page, core }) => {
  const { settings } = pagesFor(page);
  await settings.open();
  await settings.section('editor');
  await settings.setText('editor.tabSize', '4');
  await expect.poll(async () => (await core.settings.get())['editor.tabSize']).toBe(4);
  await settings.close();
});

test.describe('prompts', () => {
  test.describe('for SSH host keys', () => {
    test.use({ requires: ['ssh'] });

    test('are answered in the host-key dialog, once per hop', async ({ page, core, pick }) => {
      const { welcome, prompts, explorer } = pagesFor(page);
      const connection = await sshPostgresConnection(core, pick, 'private');
      await reloadApp(page);
      await welcome.connect('private');
      expect(await prompts.answerHostKey('acceptOnce')).toContain('22022');
      expect(await prompts.answerHostKey('acceptOnce')).toContain('bastion-b');
      await explorer.expectConnected(connection.name);
    });
  });

  test.describe('for secrets', () => {
    test.use({ requires: ['postgres'] });

    test('are answered in the secret dialog', async ({ page, core }) => {
      const { welcome, prompts, explorer } = pagesFor(page);
      const endpoint = await databaseEndpoint('postgres');
      if (!endpoint) throw new Error('No Postgres endpoint.');
      await saveConnection(
        core,
        draft('postgres', {
          name: 'asks',
          host: endpoint.host,
          port: endpoint.port,
          user: endpoint.user,
          database: 'postgres',
          ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
          secretPolicy: { dbPassword: 'ask' },
        }),
      );
      await reloadApp(page);
      await welcome.connect('asks');
      await prompts.answerSecret(endpoint.password);
      await explorer.expectConnected('asks');
    });
  });
});

test('grid and table browser: cell access, selection, editing and copy', async ({ page, core, pick }) => {
  const { welcome, explorer, grid, tableBrowser } = pagesFor(page);
  const connection = await sqliteConnection(core, pick, { name: 'shop' });
  await loadFixture(core, connection.id, 'sqlite');
  await reloadApp(page);

  await welcome.connect('shop');
  await explorer.expectConnected('shop');
  await explorer.open('suite_customers');
  await tableBrowser.expectOpen();
  await grid.waitForRows();
  expect(await grid.cellText(0, 'name')).toBe('Ada');
  expect(await tableBrowser.ranSql()).toMatch(/^SELECT/);

  await grid.select(1, 'email');
  await grid.select(2, 'email', ['Shift']);
  await grid.copy();
  // The table browser writes the clipboard from the renderer (results.copy's text), not through the core, so the
  // main process's clipboardText hook doesn't see it: read it back in the page.
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await expect.poll(clipboard).toContain('grace@example.com');
  expect(await clipboard()).toContain('linus@example.com');

  await grid.edit(0, 'name', 'Ada L.');
  expect(await grid.isDirty(0, 'name')).toBe(true);
  await tableBrowser.expectPending(1);
});

test('review-SQL dialog on committing edits', async ({ page, core, pick }) => {
  const { welcome, explorer, grid, tableBrowser, editsReview } = pagesFor(page);
  const connection = await sqliteConnection(core, pick, { name: 'shop' });
  await loadFixture(core, connection.id, 'sqlite');
  await reloadApp(page);

  await welcome.connect('shop');
  await explorer.open('suite_customers');
  await grid.waitForRows();
  await grid.edit(1, 'name', 'Grace Hopper');
  await tableBrowser.review();
  const statements = await editsReview.statementTexts();
  expect(statements.join('\n')).toMatch(/UPDATE .*suite_customers.*Grace Hopper/);
  await editsReview.commit();
  await expect(tableBrowser.pending).toBeHidden();
  expect(await querySql(core, connection.id, 'SELECT name FROM suite_customers WHERE id = 2')).toEqual([
    ['Grace Hopper'],
  ]);
});

test('editor: typing, running and the error marker', async ({ page, core, pick }) => {
  const { welcome, explorer, shell } = pagesFor(page);
  const connection = await sqliteConnection(core, pick, { name: 'shop' });
  await loadFixture(core, connection.id, 'sqlite');
  await reloadApp(page);
  await welcome.connect('shop');
  await explorer.expectConnected('shop');
  await shell.runCommand('New query', 'query.newTab');
  const editor = new Editor(page);
  await editor.type('SELECT name FROM suite_customers WHERE id = 2');
  expect(await editor.text()).toContain('WHERE id = 2');
  await editor.run();
  const results = new Grid(page, page.getByTestId('grid.root').last());
  await results.waitForRows();
  await expect.poll(() => results.cellText(0, 'name')).toBe('Grace');
  await editor.type('SELECT 1;\nSELECT name FORM suite_customers;');
  await editor.runAll();
  await editor.expectErrorMarker();
});

test('jobs panel: a running export is listed and can be cancelled', async ({ page, app, core, pick }) => {
  const { welcome, explorer, jobs, transfer } = pagesFor(page);
  const connection = await sqliteConnection(core, pick, { name: 'shop' });
  await runSql(
    core,
    connection.id,
    `CREATE TABLE suite_big (id INTEGER PRIMARY KEY, payload TEXT);
     INSERT INTO suite_big WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 2000000)
     SELECT i, printf('%.*c', 200, 'x') FROM s`,
    { timeoutMs: 300_000 },
  );
  await reloadApp(page);
  await welcome.connect('shop');
  await explorer.expectConnected('shop');
  await explorer.filter('suite_big');
  await explorer.menu('suite_big', 'transfer.export');
  const big = path.join(userFolder(), 'big.csv');
  await stubFileDialogs(app, { save: big });
  await transfer.exportTo('csv', big);
  await jobs.open();
  await expect(jobs.job('big.csv')).toBeVisible();
  await jobs.cancel('big.csv');
  await expect.poll(async () => (await core.jobs.list()).at(-1)?.status).toBe('cancelled');
});
