import { copyFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { ConnectionDraft } from '@suite/contracts';

import { expect, reloadApp, test } from '../fixtures/app';
import type { PickPaths } from '../fixtures/dialogs';
import { pagesFor } from '../pages';
import { databaseEndpoint, draft, saveConnection, sqliteConnection } from '../seed/connections';
import { loadFixture, querySql } from '../seed/fixtures';
import { newQuery, openNewWindow, openSaved, userFolder } from './helpers';

// Safety (00 §4 SAFE-1…4; SAFE-5 is tagged where each GUI write shows its SQL): safe-mode levels and their defaults,
// the confirmation dialog, the core's enforcement on every path, and environment cues.

/** A SQLite connection with the fixture tables, safe mode as given; seeded with safe mode off first. */
async function sqliteWith(
  core: Parameters<typeof saveConnection>[0],
  pick: PickPaths,
  name: string,
  fields: Partial<ConnectionDraft>,
): Promise<string> {
  const seeded = await sqliteConnection(core, pick, { name });
  await loadFixture(core, seeded.id, 'sqlite');
  await core.connections.close({ id: seeded.id });
  await saveConnection(core, { ...draft('sqlite', { name, file: seeded.file }), ...fields, id: seeded.id });
  return seeded.id;
}

test(
  'safe-mode levels per connection, with the default taken from the environment tag',
  { tag: ['@SAFE-1'] },
  async ({ page, app, core, pick }) => {
    await sqliteWith(core, pick, 'prod', { environment: 'production', safeMode: 'default' });
    await sqliteWith(core, pick, 'dev', { environment: 'development', safeMode: 'default' });
    await sqliteWith(core, pick, 'pinned', { environment: 'local', safeMode: 'confirmAll' });
    await reloadApp(page);
    await openSaved(page, 'dev');
    await expect(pagesFor(page).safety.statusLabel).toHaveText('Confirm destructive statements');
    // One connection per window: the others open in new windows.
    const pinned = await openNewWindow(app);
    await openSaved(pinned, 'pinned');
    await expect(pagesFor(pinned).safety.statusLabel).toHaveText(/Confirm every statement/i);
    const prod = await openNewWindow(app);
    await openSaved(prod, 'prod');
    const { safety } = pagesFor(prod);
    await expect(safety.statusLabel).toHaveText('Confirm writes');

    // Raising the level needs nothing; lowering it on production asks for the connection's name.
    await safety.setLevel('readOnly');
    await expect(safety.statusLabel).toHaveText('Read-only');
    await safety.setLevel('off');
    await safety.confirmLower('prod');
    await expect(safety.statusLabel).toHaveText('Off');
  },
);

test(
  'the confirmation lists the exact statements with their classification; destructive on production needs the name typed',
  { tag: ['@SAFE-2', '@SAFE-1'] },
  async ({ page, core, pick }) => {
    const id = await sqliteWith(core, pick, 'prod', { environment: 'production', safeMode: 'default' });
    await reloadApp(page);
    await openSaved(page, 'prod');
    const { reviewSql } = pagesFor(page);
    const editor = await newQuery(page);
    await editor.type("UPDATE suite_customers SET name = 'Ada' WHERE id = 1;\nDROP TABLE suite_orders;");
    await editor.runAll();

    const statements = await reviewSql.statementTexts();
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain("UPDATE suite_customers SET name = 'Ada' WHERE id = 1");
    expect(statements[1]).toContain('DROP TABLE suite_orders');
    await expect(reviewSql.kinds()).toHaveCount(2);
    await expect(reviewSql.root.getByTestId('safety.confirm.destructive')).toHaveCount(1);

    // Cancel runs nothing.
    await reviewSql.cancel();
    expect(
      await querySql(core, id, "SELECT count(*) FROM sqlite_master WHERE name = 'suite_orders'"),
    ).toEqual([[1]]);

    await editor.runAll();
    await expect(reviewSql.confirmButton()).toBeDisabled();
    await reviewSql.typedName().fill('PROD');
    await expect(reviewSql.confirmButton()).toBeDisabled();
    await reviewSql.confirm('prod');
    await expect
      .poll(() => querySql(core, id, "SELECT count(*) FROM sqlite_master WHERE name = 'suite_orders'"))
      .toEqual([[0]]);
  },
);

test(
  'read-only is enforced by the core on every path: editor, grid edits, structure, CSV import, SQL files, restore',
  { tag: ['@SAFE-3'] },
  async ({ page, core, pick }) => {
    const id = await sqliteWith(core, pick, 'locked', { environment: 'local', safeMode: 'readOnly' });
    await reloadApp(page);
    await openSaved(page, 'locked');
    const { shell, explorer, grid, tableBrowser } = pagesFor(page);

    // The editor.
    const editor = await newQuery(page);
    await editor.type("UPDATE suite_customers SET name = 'x'");
    await editor.run();
    await expect(shell.queryRunError()).toContainText(/read-only/i);

    // Grid edits: the table opens read-only.
    await explorer.open('suite_customers');
    await grid.waitForRows();
    await expect(tableBrowser.addRowButton()).toBeDisabled();
    await expect(
      core.edits.preview({
        ref: { connectionId: id, database: null, schema: null, name: 'suite_customers', kind: 'table' },
        changes: [{ op: 'delete', key: { id: 1 } }],
      }),
    ).rejects.toThrow(/READ_ONLY|read-only/i);

    // Structure changes: the menu offers Drop disabled, with the reason (hunt 8 D6), and the core refuses it anyway.
    await explorer.openMenu('suite_customers');
    await expect(explorer.menuItem('structure.drop')).toBeDisabled();
    await expect(explorer.menuItem('structure.drop')).toHaveAttribute('title', /read-only/i);
    await page.keyboard.press('Escape');
    const customers = {
      connectionId: id,
      database: null,
      schema: null,
      name: 'suite_customers',
      kind: 'table',
    } as const;
    await expect(
      core.structure.preview({
        connectionId: id,
        database: null,
        op: { kind: 'dropObject', ref: customers, cascade: false },
      }),
    ).rejects.toThrow(/READ_ONLY|read-only/i);

    // CSV import, a SQL file and a restore, straight at the core, on files the user picked (ROB-99).
    const folder = userFolder();
    const csv = path.join(folder, 'rows.csv');
    writeFileSync(csv, 'id,email,name\n9,x@example.com,X\n');
    const sqlFile = path.join(folder, 'script.sql');
    writeFileSync(sqlFile, 'DELETE FROM suite_orders;\n');
    const backup = path.join(folder, 'backup.sqlite');
    copyFileSync(path.join(folder, 'locked.sqlite'), backup);
    await pick(true, [csv, sqlFile]);
    // A SQLite restore reads a backup chosen as a database file (ROB-121).
    await pick('database', [backup]);
    await expect(
      core.transfer.importCsv({
        filePath: csv,
        target: {
          kind: 'existing',
          ref: { connectionId: id, database: null, schema: null, name: 'suite_customers', kind: 'table' },
        },
        mapping: [
          { source: 0, target: 'id' },
          { source: 1, target: 'email' },
          { source: 2, target: 'name' },
        ],
        options: {
          encoding: 'utf8',
          delimiter: ',',
          quote: '"',
          header: true,
          nullText: null,
          emptyAsNull: false,
          trim: false,
          useTransaction: true,
          onError: 'abort',
          batchRows: 100,
        },
      }),
    ).rejects.toThrow(/READ_ONLY|read-only/i);
    await expect(
      core.transfer.runSqlFile({ connectionId: id, database: null, filePath: sqlFile, stopOnError: true }),
    ).rejects.toThrow(/READ_ONLY|read-only/i);
    // A SQLite restore replaces the file, which the core refuses while a window has it open (a known gap at C2), so the
    // restore goes to a second read-only connection that no window opened.
    const spare = await sqliteWith(core, pick, 'spare', { environment: 'local', safeMode: 'readOnly' });
    await expect(
      core.transfer.restore({
        connectionId: spare,
        database: null,
        filePath: backup,
        options: { clean: false, createDatabase: false, stopOnError: true, extraArgs: [] },
      }),
    ).rejects.toThrow(/READ_ONLY|read-only/i);

    expect(await querySql(core, id, 'SELECT count(*) FROM suite_orders')).toEqual([[3]]);
    expect(await querySql(core, id, 'SELECT name FROM suite_customers WHERE id = 1')).toEqual([['Ada']]);
  },
);

test.describe('on Postgres', () => {
  test.use({ requires: ['postgres'] });

  test(
    'read-only also makes the database session read-only',
    { tag: ['@SAFE-3'] },
    async ({ page, core, databases }) => {
      const db = await databases.create('postgres');
      const endpoint = await databaseEndpoint('postgres');
      if (!endpoint) throw new Error('No Postgres endpoint.');
      await saveConnection(core, {
        ...draft('postgres', {
          name: 'pg-locked',
          host: endpoint.host,
          port: endpoint.port,
          user: endpoint.user,
          database: db.name,
          ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
          secrets: { dbPassword: endpoint.password },
          secretPolicy: { dbPassword: 'store' },
        }),
        safeMode: 'readOnly',
      });
      await reloadApp(page);
      await openSaved(page, 'pg-locked');
      const { shell } = pagesFor(page);
      const editor = await newQuery(page);
      await editor.type('SHOW transaction_read_only');
      await editor.run();
      await expect
        .poll(() => shell.resultGrid().cellText(0, 'transaction_read_only'), { timeout: 20_000 })
        .toBe('on');
    },
  );

  test(
    'switching to read-only while connected makes the open session read-only',
    {
      tag: ['@SAFE-3'],
    },
    async ({ page, databases }) => {
      const db = await databases.create('postgres');
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      const { shell, safety } = pagesFor(page);
      await safety.setLevel('readOnly');
      await expect(safety.statusLabel).toHaveText('Read-only');
      const editor = await newQuery(page);
      await editor.type('SHOW transaction_read_only');
      await editor.run();
      await expect
        .poll(() => shell.resultGrid().cellText(0, 'transaction_read_only'), { timeout: 10_000 })
        .toBe('on');
    },
  );
});

test(
  'environment cues: staging tints the title bar in the connection colour, else the environment colour; the pill uses its tag tokens; production is always red',
  { tag: ['@SAFE-4'] },
  async ({ page, app, core, pick }) => {
    await sqliteWith(core, pick, 'violet', { environment: 'staging', safeMode: 'off', color: '#7c3aed' });
    await sqliteWith(core, pick, 'prod', { environment: 'production', safeMode: 'off', color: '#16a34a' });
    await sqliteWith(core, pick, 'dev', { environment: 'development', safeMode: 'off', color: null });

    await reloadApp(page);
    await openSaved(page, 'violet');
    const violet = pagesFor(page).safety;
    // The tint alone carries production and staging, no line along the top (the maintainer, 2026-11-15).
    await expect(violet.titleBar).toHaveAttribute('data-env-tint', '');
    await expect(violet.titleBar).toHaveCSS('background-color', await violet.tintOf('#7c3aed'));
    // Staging's pill is always in the staging tokens (amber); the connection's violet stays on the tint.
    await expect(violet.badge).toHaveCSS(
      'background-color',
      await violet.cssColor('var(--env-staging-soft)'),
    );
    await expect(violet.badge.getByTestId('shared.environmentBadge.dot')).toHaveCSS(
      'background-color',
      await violet.cssColor('var(--env-staging)'),
    );

    // Development is quiet: no tint, and each window keeps its own cue.
    const devWindow = await openNewWindow(app);
    await openSaved(devWindow, 'dev');
    const devSafety = pagesFor(devWindow).safety;
    await expect(devSafety.titleBar).not.toHaveAttribute('data-env-tint');
    await expect(devSafety.titleBar).toHaveCSS(
      'background-color',
      await devSafety.cssColor('var(--sidebar)'),
    );
    // The quiet pill's dot takes the connection colour, else the tag's (dev has none).
    await expect(devSafety.badge.getByTestId('shared.environmentBadge.dot')).toHaveCSS(
      'background-color',
      await devSafety.cssColor('var(--env-development)'),
    );
    await expect(violet.titleBar).toHaveCSS('background-color', await violet.tintOf('#7c3aed'));

    // Production ignores its own green: the whole title bar is tinted the production red over the frame (maintainer,
    // 2026-11-14; #859), as the ui-kit's [data-env-tint] mixes it.
    const prodWindow = await openNewWindow(app);
    await openSaved(prodWindow, 'prod');
    const { safety } = pagesFor(prodWindow);
    await expect(safety.titleBar).toHaveAttribute('data-env-tint', '');
    await expect(safety.titleBar).toHaveCSS('background-color', await safety.tintOf('var(--env-production)'));
    await expect(safety.badge).toHaveAttribute('data-emphasis', 'production');
    await expect(safety.badge).toContainText(/production/i);
  },
);
