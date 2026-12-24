import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { Page } from '@playwright/test';
import type { CoreClient } from '@suite/rpc';

import { expect, reloadApp, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { draft, saveConnection, sshKeyFile } from '../seed/connections';
import { loadFixture, querySql, runSql } from '../seed/fixtures';
import { answerHostKeys } from '../seed/host-keys';
import { testEnv } from '../seed/test-env';
import { newQuery, openSaved, openSqlite, stubFileDialogs, userFolder } from './helpers';

// Import, export, backup (00 §4 XFER-1…4): every export format and source, CSV import with preview, mapping and
// options, SQL files, and backup and restore with the engines' tools (and SQLite's online backup API).

/** Waits for the newest job to end and returns its status. */
async function lastJobStatus(core: CoreClient): Promise<string> {
  let status = 'running';
  await expect
    .poll(
      async () => {
        const jobs = await core.jobs.list();
        status = jobs.at(-1)?.status ?? 'none';
        return status;
      },
      { timeout: 120_000 },
    )
    .not.toMatch(/running|none/);
  return status;
}

/**
 * Why a dump tool can't be used against this server, or null. The core calls a newer mysqldump compatible, but
 * mysqldump 9 fails against MySQL 8.4 (it reads INFORMATION_SCHEMA.LIBRARIES), so the major versions must match.
 */
async function dumpToolProblem(core: CoreClient, connectionId: string, tool: string): Promise<string | null> {
  const status = (await core.transfer.tools({ connectionId })).find((candidate) => candidate.name === tool);
  if (!status?.path) return `${tool} is not installed here.`;
  if (status.compatible === false || status.compatible === null)
    return `${tool} (${status.version ?? 'unknown version'}) can't be used with this server here.`;
  const [server] = await querySql(core, connectionId, 'SELECT VERSION()');
  const version = server?.[0];
  const serverMajor = /^(\d+)/.exec(typeof version === 'string' ? version : '')?.[1];
  const toolMajor = /Ver (\d+)|\) (\d+)/
    .exec(status.version ?? '')
    ?.slice(1)
    .find(Boolean);
  if (serverMajor && toolMajor && Number(toolMajor) > Number(serverMajor))
    return `${tool} ${toolMajor} is newer than the server (${serverMajor}) and fails against it.`;
  return null;
}

test(
  'export a table to CSV, TSV, JSON, NDJSON and SQL INSERT, with the job in the jobs panel',
  { tag: ['@XFER-1'] },
  async ({ page, app, core, pick }) => {
    await openSqlite(page, core, pick);
    const { explorer, transfer } = pagesFor(page);
    const folder = userFolder();
    const expected: Record<string, (text: string) => void> = {
      csv: (text) => expect(text).toMatch(/^id,email,name\r?\n1,ada@example\.com,Ada/),
      tsv: (text) => expect(text).toMatch(/^id\temail\tname\r?\n1\tada@example\.com\tAda/),
      json: (text) => expect(JSON.parse(text)).toHaveLength(3),
      ndjson: (text) =>
        expect(
          text
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as unknown),
        ).toHaveLength(3),
      sql: (text) => expect(text).toMatch(/INSERT INTO .*suite_customers.*'ada@example\.com'/s),
    };
    for (const [format, check] of Object.entries(expected)) {
      const file = path.join(folder, `customers.${format}`);
      await stubFileDialogs(app, { save: file });
      await explorer.menu('suite_customers', 'transfer.export');
      await expect(transfer.exportSource()).toContainText('suite_customers');
      await transfer.exportTo(format as 'csv', file);
      expect(await lastJobStatus(core)).toBe('ok');
      check(readFileSync(file, 'utf8'));
    }
    await transfer.openJobs();
    await expect(transfer.jobStatuses()).toHaveCount(5);
  },
);

test('export an existing query result', { tag: ['@XFER-1'] }, async ({ page, app, core, pick }) => {
  await openSqlite(page, core, pick);
  const { transfer, shell } = pagesFor(page);
  const editor = await newQuery(page);
  await editor.type('SELECT id, amount FROM suite_orders WHERE amount > 10');
  await editor.run();
  const results = shell.resultGrid();
  await results.waitForRows();
  // Known gap at C2 (docs/checkpoints/c2.md): the result toolbar's Export… appears once a cell is selected.
  await results.select(0, 'id');
  await shell.resultAction('transfer.export').click();
  const fromResult = path.join(userFolder(), 'result.json');
  await stubFileDialogs(app, { save: fromResult });
  await transfer.exportTo('json', fromResult);
  expect(await lastJobStatus(core)).toBe('ok');
  expect(JSON.parse(readFileSync(fromResult, 'utf8'))).toEqual([
    { id: 1, amount: 12.5 },
    { id: 3, amount: 30 },
  ]);
});

// Hunt 8 F9: "The current result" is what the grid shows, with its local sort and quick filter.
test(
  'export a sorted, filtered query result as the grid shows it',
  { tag: ['@XFER-1', '@SQL-14'] },
  async ({ page, app, core, pick }) => {
    await openSqlite(page, core, pick);
    const { transfer, shell } = pagesFor(page);
    const editor = await newQuery(page);
    await editor.type('SELECT id, name FROM suite_customers');
    await editor.run();
    const results = shell.resultGrid();
    await results.waitForRows();
    await results.sortBy('name');
    await results.sortBy('name');
    await expect.poll(() => results.cellText(0, 'name')).toBe('Linus');
    await shell.resultFilter().fill('a');
    await expect.poll(() => results.cellText(0, 'name')).toBe('Grace');
    await results.select(0, 'id');
    await shell.resultAction('transfer.export').click();
    const file = path.join(userFolder(), 'sorted.csv');
    await stubFileDialogs(app, { save: file });
    await transfer.exportTo('csv', file);
    expect(await lastJobStatus(core)).toBe('ok');
    expect(readFileSync(file, 'utf8').trim().split(/\r?\n/)).toEqual(['id,name', '2,Grace', '1,Ada']);
  },
);

test(
  'export a filtered table from the table browser',
  {
    tag: ['@XFER-1'],
  },
  async ({ page, app, core, pick }) => {
    await openSqlite(page, core, pick);
    const { explorer, tableBrowser, grid, transfer } = pagesFor(page);
    await explorer.open('suite_customers');
    await grid.waitForRows();
    await grid.menu(0, 'name', 'filter.eq');
    await tableBrowser.expectSql(/WHERE/);
    await (await tableBrowser.contribution('transfer.export')).click();
    const filtered = path.join(userFolder(), 'filtered.csv');
    await stubFileDialogs(app, { save: filtered });
    await transfer.exportTo('csv', filtered);
    expect(await lastJobStatus(core)).toBe('ok');
    expect(readFileSync(filtered, 'utf8').trim().split(/\r?\n/)).toEqual([
      'id,email,name',
      '1,ada@example.com,Ada',
    ]);
  },
);

test(
  'an export streams with progress and can be cancelled',
  { tag: ['@XFER-1'] },
  async ({ page, app, core, pick }) => {
    const connection = await openSqlite(page, core, pick);
    await runSql(
      core,
      connection.id,
      `CREATE TABLE suite_big (id INTEGER PRIMARY KEY, payload TEXT);
       INSERT INTO suite_big WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 2000000)
       SELECT i, printf('%.*c', 200, 'x') FROM s`,
      { timeoutMs: 300_000 },
    );
    const { explorer, transfer } = pagesFor(page);
    await explorer.filter('suite_big');
    await explorer.menu('suite_big', 'transfer.export');
    const big = path.join(userFolder(), 'big.csv');
    await stubFileDialogs(app, { save: big });
    await transfer.exportTo('csv', big);
    await transfer.openJobs();
    await expect.poll(async () => (await core.jobs.list()).at(-1)?.processed ?? 0).toBeGreaterThan(0);
    await transfer.cancelFirstJob();
    expect(await lastJobStatus(core)).toBe('cancelled');
  },
);

/** Selects both fixture tables in the explorer and opens Export… on them. */
async function exportBothTables(page: Page): Promise<void> {
  const { explorer, transfer } = pagesFor(page);
  await explorer.filter('suite_');
  await explorer.node('suite_customers').click();
  await explorer.node('suite_orders').click({ modifiers: ['ControlOrMeta'] });
  await explorer.menu('suite_orders', 'transfer.export');
  await expect(transfer.exportSource()).toContainText('2 tables, one file each');
}

test(
  'export several tables selected in the explorer, one file each',
  { tag: ['@XFER-1'] },
  async ({ page, app, core, pick }) => {
    await openSqlite(page, core, pick);
    await exportBothTables(page);
    const folder = path.join(userFolder(), 'both');
    mkdirSync(folder);
    await stubFileDialogs(app, { directory: folder });
    await pagesFor(page).transfer.exportTo('csv', folder);
    expect(await lastJobStatus(core)).toBe('ok');
    expect(readdirSync(folder).sort()).toEqual(['suite_customers.csv', 'suite_orders.csv']);
    expect(readFileSync(path.join(folder, 'suite_orders.csv'), 'utf8')).toMatch(/^id,customer_id,amount/);
  },
);

test(
  'a SQL export of several tables inserts into each table',
  {
    tag: ['@XFER-1'],
  },
  async ({ page, app, core, pick }) => {
    await openSqlite(page, core, pick);
    await exportBothTables(page);
    const folder = path.join(userFolder(), 'both');
    mkdirSync(folder);
    await stubFileDialogs(app, { directory: folder });
    await pagesFor(page).transfer.exportTo('sql', folder);
    expect(await lastJobStatus(core)).toBe('ok');
    expect(readFileSync(path.join(folder, 'suite_orders.sql'), 'utf8')).toMatch(/INSERT INTO "suite_orders"/);
  },
);

test(
  'import a CSV into an existing table and into a new one: preview, mapping, type inference, transaction, error policy',
  { tag: ['@XFER-2', '@SAFE-5'] },
  async ({ page, app, core, pick }) => {
    const connection = await openSqlite(page, core, pick);
    const { shell, transfer, editsReview } = pagesFor(page);
    const csv = path.join(userFolder(), 'people.csv');
    writeFileSync(
      csv,
      'email,full_name,joined\nkay@example.com,Kay,2026-01-02\nlee@example.com,Lee,2026-02-03\n',
    );
    await stubFileDialogs(app, { open: [csv] });

    // Into suite_customers, mapping full_name → name.
    await shell.runCommand('Import CSV', 'transfer.importCsv');
    await transfer.importFile(csv);
    await expect(transfer.sampleRows()).toHaveCount(2);
    await transfer.next();
    await expect(transfer.step('target')).toBeVisible();
    await transfer.importInto('existing', 'suite_customers');
    await transfer.next();
    await expect(transfer.step('mapping')).toBeVisible();
    await transfer.mapping(1).selectOption('name');
    await transfer.mapping(2).selectOption({ index: 0 });
    await transfer.next();
    await expect(transfer.step('options')).toBeVisible();
    await expect(transfer.option('transaction')).toBeVisible();
    await expect(transfer.option('onError')).toBeVisible();
    await transfer.startImport();
    // The exact SQL first (SAFE-5), then the import runs it.
    expect((await editsReview.statementTexts()).join('\n')).toMatch(
      /INSERT INTO "suite_customers" \("email", "name"\)/,
    );
    // From the keyboard: a click is intercepted (see the test.fail below).
    await editsReview.commitWithKeyboard();
    expect(await lastJobStatus(core)).toBe('ok');
    expect(
      await querySql(
        core,
        connection.id,
        "SELECT name FROM suite_customers WHERE email IN ('kay@example.com', 'lee@example.com') ORDER BY name",
      ),
    ).toEqual([['Kay'], ['Lee']]);

    // Into a new table, with the types inferred from the file.
    await shell.runCommand('Import CSV', 'transfer.importCsv');
    await transfer.importFile(csv);
    await transfer.next();
    await transfer.importInto('new', 'suite_people');
    await expect(transfer.newColumn(0, 'name')).toHaveValue('email');
    await expect(transfer.newColumn(2, 'type')).toHaveValue(/date|text/i);
    await transfer.next();
    await transfer.next();
    await transfer.startImport();
    expect((await editsReview.statementTexts()).join('\n')).toMatch(/CREATE TABLE "suite_people"/);
    await editsReview.commitWithKeyboard();
    expect(await lastJobStatus(core)).toBe('ok');
    expect(await querySql(core, connection.id, 'SELECT count(*) FROM suite_people')).toEqual([[2]]);
  },
);

test(
  "the import's review can be confirmed with a click",
  {
    tag: ['@XFER-2', '@SAFE-5'],
  },
  async ({ page, app, core, pick }) => {
    const connection = await openSqlite(page, core, pick);
    const { shell, transfer, editsReview } = pagesFor(page);
    const csv = path.join(userFolder(), 'people.csv');
    writeFileSync(csv, 'id,email,name\n7,kay@example.com,Kay\n');
    await stubFileDialogs(app, { open: [csv] });
    await shell.runCommand('Import CSV', 'transfer.importCsv');
    await transfer.importFile(csv);
    await transfer.next();
    await transfer.importInto('existing', 'suite_customers');
    await transfer.next();
    await transfer.next();
    await transfer.startImport();
    await expect(editsReview.root).toBeVisible();
    await page.getByTestId('edits.review.commit').click({ timeout: 5_000 });
    expect(await lastJobStatus(core)).toBe('ok');
    expect(await querySql(core, connection.id, 'SELECT name FROM suite_customers WHERE id = 7')).toEqual([
      ['Kay'],
    ]);
  },
);

test(
  'run a SQL file: it streams, shows progress, and can stop on the first error',
  { tag: ['@XFER-3'] },
  async ({ page, app, core, pick }) => {
    // The file runs twice, 5,000 commits and console entries each. In the dev run of 2026-10-20, a busy machine took
    // 44 s over the first run, and the window answered no call for a minute after it (ROB-135).
    test.slow();
    const connection = await openSqlite(page, core, pick);
    const { shell, transfer } = pagesFor(page);
    const file = path.join(userFolder(), 'script.sql');
    const lines = ['CREATE TABLE suite_script (n INTEGER);'];
    for (let i = 0; i < 5000; i++) lines.push(`INSERT INTO suite_script VALUES (${i});`);
    lines.push('INSERT INTO nope VALUES (1);', 'INSERT INTO suite_script VALUES (-1);');
    writeFileSync(file, lines.join('\n'));
    await stubFileDialogs(app, { open: [file] });

    await shell.runCommand('Run SQL file', 'transfer.runSqlFile');
    await transfer.runSqlFile(file, true);
    expect(await lastJobStatus(core)).toBe('error');
    expect(await querySql(core, connection.id, 'SELECT count(*) FROM suite_script')).toEqual([[5000]]);
    await transfer.openJobs();
    await expect(transfer.jobStatuses().first()).toBeVisible();
    expect((await core.jobs.list()).at(-1)?.processed).toBeGreaterThanOrEqual(5000);

    // Without stopping, the statement after the error runs too.
    await shell.runCommand('Run SQL file', 'transfer.runSqlFile');
    await transfer.runSqlFile(file, false);
    await lastJobStatus(core);
    expect(await querySql(core, connection.id, 'SELECT count(*) FROM suite_script WHERE n = -1')).toEqual([
      [1],
    ]);
  },
);

test(
  'SQLite: back up with the online backup API, then restore by opening the backup',
  { tag: ['@XFER-4'] },
  async ({ page, app, core, pick }) => {
    await openSqlite(page, core, pick);
    const { shell, transfer, explorer } = pagesFor(page);
    const backup = path.join(userFolder(), 'backup.sqlite');
    await stubFileDialogs(app, { save: backup, open: [backup] });
    await shell.runCommand('Back up', 'transfer.backup');
    await transfer.backupTo(backup);
    expect(await lastJobStatus(core)).toBe('ok');
    expect(existsSync(backup)).toBe(true);
    const copy = new DatabaseSync(backup, { readOnly: true });
    expect(copy.prepare('SELECT count(*) AS n FROM suite_customers').get()).toEqual({ n: 3 });
    copy.close();

    await shell.runCommand('Restore', 'transfer.restore');
    await transfer.restoreFrom(backup, 'open');
    await explorer.expectConnected('backup.sqlite');
  },
);

test(
  'SQLite: restore by replacing the open database with the backup',
  { tag: ['@XFER-4'] },
  async ({ page, app, core, pick }) => {
    const connection = await openSqlite(page, core, pick);
    const { shell, transfer, confirm } = pagesFor(page);
    const backup = path.join(userFolder(), 'backup.sqlite');
    await stubFileDialogs(app, { save: backup, open: [backup] });
    await shell.runCommand('Back up', 'transfer.backup');
    await transfer.backupTo(backup);
    expect(await lastJobStatus(core)).toBe('ok');
    await runSql(core, connection.id, 'DELETE FROM suite_orders');
    const jobsBefore = (await core.jobs.list()).length;
    await shell.runCommand('Restore', 'transfer.restore');
    await transfer.restoreFrom(backup, 'replace');
    // Replacing is destructive, and closes the connection while the file is swapped: it asks first.
    await expect(confirm.root).toContainText(/close/i);
    await confirm.confirm();
    await expect
      .poll(async () => (await core.jobs.list()).length, { timeout: 30_000 })
      .toBeGreaterThan(jobsBefore);
    expect(await lastJobStatus(core)).toBe('ok');
    await expect
      .poll(() => querySql(core, connection.id, 'SELECT count(*) FROM suite_orders').catch(() => null), {
        timeout: 30_000,
      })
      .toEqual([[3]]);
  },
);

test.describe('MySQL with mysqldump and mysql', () => {
  test.use({ requires: ['mysql'] });

  test(
    'back up a database, lose rows, restore it',
    { tag: ['@XFER-4'] },
    async ({ page, app, core, databases }) => {
      const db = await databases.create('mysql');
      const problem = await dumpToolProblem(core, db.connection.id, 'mysqldump');
      test.skip(problem !== null, problem ?? '');
      await loadFixture(core, db.connection.id, 'mysql');
      const { shell, transfer } = pagesFor(page);
      const file = path.join(userFolder(), 'mysql.sql');

      await reloadApp(page);
      await openSaved(page, db.connection.name);
      await stubFileDialogs(app, { save: file, open: [file] });
      await shell.runCommand('Back up', 'transfer.backup');
      await expect(transfer.tool('mysqldump')).toBeVisible();
      await transfer.backupTo(file);
      expect(await lastJobStatus(core)).toBe('ok');
      expect(readFileSync(file, 'utf8')).toContain('suite_customers');

      await runSql(core, db.connection.id, 'DELETE FROM suite_orders');
      await shell.runCommand('Restore', 'transfer.restore');
      await transfer.restoreFrom(file);
      expect(await lastJobStatus(core)).toBe('ok');
      expect(await querySql(core, db.connection.id, 'SELECT count(*) FROM suite_orders')).toEqual([[3]]);
    },
  );
});

test.describe('Postgres with pg_dump and pg_restore', () => {
  test.use({ requires: ['postgres'] });

  test(
    'back up a database, lose rows, restore it',
    { tag: ['@XFER-4'] },
    async ({ page, app, core, databases }) => {
      const db = await databases.create('postgres');
      const problem = await dumpToolProblem(core, db.connection.id, 'pg_dump');
      test.skip(problem !== null, problem ?? '');
      await loadFixture(core, db.connection.id, 'postgres');
      const { shell, transfer } = pagesFor(page);
      const file = path.join(userFolder(), 'pg.dump');
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      await stubFileDialogs(app, { save: file, open: [file] });
      await shell.runCommand('Back up', 'transfer.backup');
      await transfer.backupTo(file, 'custom');
      expect(await lastJobStatus(core)).toBe('ok');
      await runSql(core, db.connection.id, 'DELETE FROM suite_orders');
      await shell.runCommand('Restore', 'transfer.restore');
      await transfer.restoreFrom(file);
      await pagesFor(page)
        .reviewSql.confirm()
        .catch(() => undefined);
      expect(await lastJobStatus(core)).toBe('ok');
      expect(await querySql(core, db.connection.id, 'SELECT count(*) FROM suite_orders')).toEqual([['3']]);
    },
  );
});

test.describe('through an SSH tunnel', () => {
  test.use({ requires: ['mysql', 'ssh'] });

  test(
    'mysqldump reaches mysql-private through the bastions',
    { tag: ['@XFER-4', '@CONN-5'] },
    async ({ page, app, core, pick }) => {
      const { BASTION_A, BASTION_B, PRIVATE_DATABASES, testCredentials } = await testEnv();
      const credentials = testCredentials();
      const target = PRIVATE_DATABASES.find((database) => database.service === 'mysql-private');
      if (!target) throw new Error('mysql-private is missing.');
      const keyFile = await sshKeyFile();
      await pick('key', [keyFile]);
      const connection = await saveConnection(
        core,
        draft('mysql', {
          name: 'mysql-private',
          host: target.host,
          port: target.port,
          user: 'root',
          database: 'mysql',
          ssh: {
            hops: [
              {
                alias: null,
                host: BASTION_A.host,
                port: BASTION_A.port,
                user: credentials.sshUser,
                auth: 'key',
                keyFile,
              },
              {
                alias: null,
                host: BASTION_B.host,
                port: BASTION_B.port,
                user: credentials.sshUser,
                auth: 'key',
                keyFile,
              },
            ],
          },
          secrets: { dbPassword: credentials.mysqlPassword },
          secretPolicy: { dbPassword: 'store' },
        }),
      );
      // The core client opens the connection to read the server version: it answers the host-key prompts.
      const answers = await answerHostKeys(core);
      const problem = await dumpToolProblem(core, connection.id, 'mysqldump');
      answers.stop();
      await core.connections.close({ id: connection.id });
      test.skip(problem !== null, problem ?? '');
      await reloadApp(page);
      const { welcome, prompts, explorer, shell, transfer } = pagesFor(page);
      await welcome.connect('mysql-private');
      for (;;) {
        await expect(prompts.hostKey.or(explorer.connectionName).first()).toBeVisible({ timeout: 30_000 });
        if (!(await prompts.hostKey.isVisible())) break;
        await prompts.answerHostKey('acceptOnce');
      }
      const file = path.join(userFolder(), 'private.sql');
      await stubFileDialogs(app, { save: file });
      await shell.runCommand('Back up', 'transfer.backup');
      await transfer.backupTo(file);
      expect(await lastJobStatus(core)).toBe('ok');
      expect(readFileSync(file, 'utf8')).toMatch(/CREATE TABLE/);
    },
  );
});
