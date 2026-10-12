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
import { newQuery, openSaved, openSqlite } from './helpers';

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
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    const { explorer, transfer } = pagesFor(page);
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
      sql: (text) => expect(text).toMatch(/INSERT INTO .*ft_customers.*'ada@example\.com'/s),
    };
    for (const [format, check] of Object.entries(expected)) {
      const file = path.join(dataDir, `customers.${format}`);
      await explorer.menu('ft_customers', 'transfer.export');
      await expect(transfer.exportSource()).toContainText('ft_customers');
      await transfer.exportTo(format as 'csv', file);
      expect(await lastJobStatus(core)).toBe('ok');
      check(readFileSync(file, 'utf8'));
    }
    await transfer.openJobs();
    await expect(transfer.jobStatuses()).toHaveCount(5);
  },
);

test('export an existing query result', { tag: ['@XFER-1'] }, async ({ page, core, dataDir }) => {
  await openSqlite(page, core, dataDir);
  const { transfer, shell } = pagesFor(page);
  const editor = await newQuery(page);
  await editor.type('SELECT id, amount FROM ft_orders WHERE amount > 10');
  await editor.run();
  const results = shell.resultGrid();
  await results.waitForRows();
  // Known gap at C2 (docs/checkpoints/c2.md): the result toolbar's Export… appears once a cell is selected.
  await results.select(0, 'id');
  await shell.resultAction('transfer.export').click();
  const fromResult = path.join(dataDir, 'result.json');
  await transfer.exportTo('json', fromResult);
  expect(await lastJobStatus(core)).toBe('ok');
  expect(JSON.parse(readFileSync(fromResult, 'utf8'))).toEqual([
    { id: 1, amount: 12.5 },
    { id: 3, amount: 30 },
  ]);
});

test.fail(
  'export a filtered table from the table browser',
  {
    tag: ['@XFER-1'],
    annotation: {
      type: 'bug',
      description:
        'With a filter applied, the table browser\'s Export… fails: "The params for "transfer.export" could not be ' +
        'sent over the port." (INVALID_INPUT), and the dialog stays open.',
    },
  },
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    const { explorer, tableBrowser, grid, transfer } = pagesFor(page);
    await explorer.open('ft_customers');
    await grid.waitForRows();
    await grid.menu(0, 'name', 'filter.eq');
    await tableBrowser.expectSql(/WHERE/);
    await tableBrowser.contribution('transfer.export').click();
    const filtered = path.join(dataDir, 'filtered.csv');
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
  async ({ page, core, dataDir }) => {
    const connection = await openSqlite(page, core, dataDir);
    await runSql(
      core,
      connection.id,
      `CREATE TABLE ft_big (id INTEGER PRIMARY KEY, payload TEXT);
       INSERT INTO ft_big WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 2000000)
       SELECT i, printf('%.*c', 200, 'x') FROM s`,
      { timeoutMs: 300_000 },
    );
    const { explorer, transfer } = pagesFor(page);
    await explorer.filter('ft_big');
    await explorer.menu('ft_big', 'transfer.export');
    await transfer.exportTo('csv', path.join(dataDir, 'big.csv'));
    await transfer.openJobs();
    await expect.poll(async () => (await core.jobs.list()).at(-1)?.processed ?? 0).toBeGreaterThan(0);
    await transfer.cancelFirstJob();
    expect(await lastJobStatus(core)).toBe('cancelled');
  },
);

/** Selects both fixture tables in the explorer and opens Export… on them. */
async function exportBothTables(page: Page): Promise<void> {
  const { explorer, transfer } = pagesFor(page);
  await explorer.filter('ft_');
  await explorer.node('ft_customers').click();
  await explorer.node('ft_orders').click({ modifiers: ['ControlOrMeta'] });
  await explorer.menu('ft_orders', 'transfer.export');
  await expect(transfer.exportSource()).toContainText('2 tables, one file each');
}

test(
  'export several tables selected in the explorer, one file each',
  { tag: ['@XFER-1'] },
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    await exportBothTables(page);
    const folder = path.join(dataDir, 'both');
    mkdirSync(folder);
    await pagesFor(page).transfer.exportTo('csv', folder);
    expect(await lastJobStatus(core)).toBe('ok');
    expect(readdirSync(folder).sort()).toEqual(['ft_customers.csv', 'ft_orders.csv']);
    expect(readFileSync(path.join(folder, 'ft_orders.csv'), 'utf8')).toMatch(/^id,customer_id,amount/);
  },
);

test.fail(
  'a SQL export of several tables inserts into each table',
  {
    tag: ['@XFER-1'],
    annotation: {
      type: 'bug',
      description:
        'Exporting several tables as SQL INSERT writes INSERT INTO "export" (the dialog\'s default table name) in ' +
        "every file instead of each table's own name.",
    },
  },
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    await exportBothTables(page);
    const folder = path.join(dataDir, 'both');
    mkdirSync(folder);
    await pagesFor(page).transfer.exportTo('sql', folder);
    expect(await lastJobStatus(core)).toBe('ok');
    expect(readFileSync(path.join(folder, 'ft_orders.sql'), 'utf8')).toMatch(/INSERT INTO "ft_orders"/);
  },
);

test(
  'import a CSV into an existing table and into a new one: preview, mapping, type inference, transaction, error policy',
  { tag: ['@XFER-2', '@SAFE-5'] },
  async ({ page, core, dataDir }) => {
    const connection = await openSqlite(page, core, dataDir);
    const { shell, transfer, editsReview } = pagesFor(page);
    const csv = path.join(dataDir, 'people.csv');
    writeFileSync(
      csv,
      'email,full_name,joined\nkay@example.com,Kay,2026-01-02\nlee@example.com,Lee,2026-02-03\n',
    );

    // Into ft_customers, mapping full_name → name.
    await shell.runCommand('Import CSV', 'transfer.importCsv');
    await transfer.importFile(csv);
    await expect(transfer.sampleRows()).toHaveCount(2);
    await transfer.next();
    await expect(transfer.step('target')).toBeVisible();
    await transfer.importInto('existing', 'ft_customers');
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
      /INSERT INTO "ft_customers" \("email", "name"\)/,
    );
    // From the keyboard: a click is intercepted (see the test.fail below).
    await editsReview.commitWithKeyboard();
    expect(await lastJobStatus(core)).toBe('ok');
    expect(
      await querySql(
        core,
        connection.id,
        "SELECT name FROM ft_customers WHERE email IN ('kay@example.com', 'lee@example.com') ORDER BY name",
      ),
    ).toEqual([['Kay'], ['Lee']]);

    // Into a new table, with the types inferred from the file.
    await shell.runCommand('Import CSV', 'transfer.importCsv');
    await transfer.importFile(csv);
    await transfer.next();
    await transfer.importInto('new', 'ft_people');
    await expect(transfer.newColumn(0, 'name')).toHaveValue('email');
    await expect(transfer.newColumn(2, 'type')).toHaveValue(/date|text/i);
    await transfer.next();
    await transfer.next();
    await transfer.startImport();
    expect((await editsReview.statementTexts()).join('\n')).toMatch(/CREATE TABLE "ft_people"/);
    await editsReview.commitWithKeyboard();
    expect(await lastJobStatus(core)).toBe('ok');
    expect(await querySql(core, connection.id, 'SELECT count(*) FROM ft_people')).toEqual([[2]]);
  },
);

test.fail(
  "the import's review can be confirmed with a click",
  {
    tag: ['@XFER-2', '@SAFE-5'],
    annotation: {
      type: 'bug',
      description:
        'The CSV import wizard\'s dialog overlay covers its "Review the import" dialog, so clicking Import is ' +
        'intercepted and nothing happens; Enter on the focused button works.',
    },
  },
  async ({ page, core, dataDir }) => {
    const connection = await openSqlite(page, core, dataDir);
    const { shell, transfer, editsReview } = pagesFor(page);
    const csv = path.join(dataDir, 'people.csv');
    writeFileSync(csv, 'id,email,name\n7,kay@example.com,Kay\n');
    await shell.runCommand('Import CSV', 'transfer.importCsv');
    await transfer.importFile(csv);
    await transfer.next();
    await transfer.importInto('existing', 'ft_customers');
    await transfer.next();
    await transfer.next();
    await transfer.startImport();
    await expect(editsReview.root).toBeVisible();
    await page.getByTestId('edits.review.commit').click({ timeout: 5_000 });
    expect(await lastJobStatus(core)).toBe('ok');
    expect(await querySql(core, connection.id, 'SELECT name FROM ft_customers WHERE id = 7')).toEqual([
      ['Kay'],
    ]);
  },
);

test(
  'run a SQL file: it streams, shows progress, and can stop on the first error',
  { tag: ['@XFER-3'] },
  async ({ page, core, dataDir }) => {
    const connection = await openSqlite(page, core, dataDir);
    const { shell, transfer } = pagesFor(page);
    const file = path.join(dataDir, 'script.sql');
    const lines = ['CREATE TABLE ft_script (n INTEGER);'];
    for (let i = 0; i < 5000; i++) lines.push(`INSERT INTO ft_script VALUES (${i});`);
    lines.push('INSERT INTO nope VALUES (1);', 'INSERT INTO ft_script VALUES (-1);');
    writeFileSync(file, lines.join('\n'));

    await shell.runCommand('Run SQL file', 'transfer.runSqlFile');
    await transfer.runSqlFile(file, true);
    expect(await lastJobStatus(core)).toBe('error');
    expect(await querySql(core, connection.id, 'SELECT count(*) FROM ft_script')).toEqual([[5000]]);
    await transfer.openJobs();
    await expect(transfer.jobStatuses().first()).toBeVisible();
    expect((await core.jobs.list()).at(-1)?.processed).toBeGreaterThanOrEqual(5000);

    // Without stopping, the statement after the error runs too.
    await shell.runCommand('Run SQL file', 'transfer.runSqlFile');
    await transfer.runSqlFile(file, false);
    await lastJobStatus(core);
    expect(await querySql(core, connection.id, 'SELECT count(*) FROM ft_script WHERE n = -1')).toEqual([[1]]);
  },
);

test(
  'SQLite: back up with the online backup API, then restore by opening the backup',
  { tag: ['@XFER-4'] },
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    const { shell, transfer, explorer } = pagesFor(page);
    const backup = path.join(dataDir, 'backup.sqlite');
    await shell.runCommand('Back up', 'transfer.backup');
    await transfer.backupTo(backup);
    expect(await lastJobStatus(core)).toBe('ok');
    expect(existsSync(backup)).toBe(true);
    const copy = new DatabaseSync(backup, { readOnly: true });
    expect(copy.prepare('SELECT count(*) AS n FROM ft_customers').get()).toEqual({ n: 3 });
    copy.close();

    await shell.runCommand('Restore', 'transfer.restore');
    await transfer.restoreFrom(backup, 'open');
    await explorer.expectConnected('backup.sqlite');
  },
);

test(
  'SQLite: restore by replacing the open database with the backup',
  { tag: ['@XFER-4'] },
  async ({ page, core, dataDir }) => {
    const connection = await openSqlite(page, core, dataDir);
    const { shell, transfer, confirm } = pagesFor(page);
    const backup = path.join(dataDir, 'backup.sqlite');
    await shell.runCommand('Back up', 'transfer.backup');
    await transfer.backupTo(backup);
    expect(await lastJobStatus(core)).toBe('ok');
    await runSql(core, connection.id, 'DELETE FROM ft_orders');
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
      .poll(() => querySql(core, connection.id, 'SELECT count(*) FROM ft_orders').catch(() => null), {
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
    async ({ page, core, databases, dataDir }) => {
      const db = await databases.create('mysql');
      const problem = await dumpToolProblem(core, db.connection.id, 'mysqldump');
      test.skip(problem !== null, problem ?? '');
      await loadFixture(core, db.connection.id, 'mysql');
      const { shell, transfer } = pagesFor(page);
      const file = path.join(dataDir, 'mysql.sql');

      await reloadApp(page);
      await openSaved(page, db.connection.name);
      await shell.runCommand('Back up', 'transfer.backup');
      await expect(transfer.tool('mysqldump')).toBeVisible();
      await transfer.backupTo(file);
      expect(await lastJobStatus(core)).toBe('ok');
      expect(readFileSync(file, 'utf8')).toContain('ft_customers');

      await runSql(core, db.connection.id, 'DELETE FROM ft_orders');
      await shell.runCommand('Restore', 'transfer.restore');
      await transfer.restoreFrom(file);
      expect(await lastJobStatus(core)).toBe('ok');
      expect(await querySql(core, db.connection.id, 'SELECT count(*) FROM ft_orders')).toEqual([[3]]);
    },
  );
});

test.describe('Postgres with pg_dump and pg_restore', () => {
  test.use({ requires: ['postgres'] });

  test(
    'back up a database, lose rows, restore it',
    { tag: ['@XFER-4'] },
    async ({ page, core, databases, dataDir }) => {
      const db = await databases.create('postgres');
      const problem = await dumpToolProblem(core, db.connection.id, 'pg_dump');
      test.skip(problem !== null, problem ?? '');
      await loadFixture(core, db.connection.id, 'postgres');
      const { shell, transfer } = pagesFor(page);
      const file = path.join(dataDir, 'pg.dump');
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      await shell.runCommand('Back up', 'transfer.backup');
      await transfer.backupTo(file, 'custom');
      expect(await lastJobStatus(core)).toBe('ok');
      await runSql(core, db.connection.id, 'DELETE FROM ft_orders');
      await shell.runCommand('Restore', 'transfer.restore');
      await transfer.restoreFrom(file);
      await pagesFor(page)
        .reviewSql.confirm()
        .catch(() => undefined);
      expect(await lastJobStatus(core)).toBe('ok');
      expect(await querySql(core, db.connection.id, 'SELECT count(*) FROM ft_orders')).toEqual([['3']]);
    },
  );
});

test.describe('through an SSH tunnel', () => {
  test.use({ requires: ['mysql', 'ssh'] });

  test(
    'mysqldump reaches mysql-private through the bastions',
    { tag: ['@XFER-4', '@CONN-5'] },
    async ({ page, core, dataDir }) => {
      const { BASTION_A, BASTION_B, PRIVATE_DATABASES, testCredentials } = await testEnv();
      const credentials = testCredentials();
      const target = PRIVATE_DATABASES.find((database) => database.service === 'mysql-private');
      if (!target) throw new Error('mysql-private is missing.');
      const keyFile = await sshKeyFile();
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
      const file = path.join(dataDir, 'private.sql');
      await shell.runCommand('Back up', 'transfer.backup');
      await transfer.backupTo(file);
      expect(await lastJobStatus(core)).toBe('ok');
      expect(readFileSync(file, 'utf8')).toMatch(/CREATE TABLE/);
    },
  );
});
