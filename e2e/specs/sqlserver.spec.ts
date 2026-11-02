import type { Page } from '@playwright/test';
import type { ConnectionDraft, SafeModeLevel } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

import { expect, reloadApp, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { draft, saveConnection } from '../seed/connections';
import { querySql, runSql } from '../seed/fixtures';
import { testEnv } from '../seed/test-env';
import { newQuery, openSaved } from './helpers';

// SQL Server (00 §4 MSSQL-1…6, WP 5.3). The first test needs no server: unencrypted TDS to another computer is
// refused before anything is sent. The others run against the test environment's SQL Server 2022 (127.0.0.1:31433,
// TLS from the test CA, `pnpm test:env:up`), each in a fresh database of its own, and are skipped without it. The
// image is amd64 only, so the matrix lists them for Linux.

test(
  'unencrypted TDS to another computer is refused before anything is sent',
  { tag: ['@MSSQL-2'] },
  async ({ page }) => {
    const { welcome } = pagesFor(page);
    const form = await welcome.newConnection();
    await form.engine('sqlserver');
    await form.name('remote');
    await form.fill({ host: 'db.example.com', port: 1433, user: 'sa' });
    await form.tls('disable');
    await form.test();
    await expect(form.testOutcome()).toContainText(
      'only for a server on this computer or inside an SSH tunnel',
    );
    await form.cancel();
  },
);

/** The fixture tables of e2e/seed/fixtures.ts in T-SQL, a batch each. */
const FIXTURE = [
  'CREATE TABLE suite_customers (id int PRIMARY KEY, email nvarchar(200) NOT NULL UNIQUE, name nvarchar(200) NOT NULL)',
  `CREATE TABLE suite_orders (id int PRIMARY KEY, customer_id int NOT NULL
    REFERENCES suite_customers (id) ON DELETE CASCADE, amount decimal(10, 2) NOT NULL)`,
  `INSERT INTO suite_customers (id, email, name) VALUES
    (1, N'ada@example.com', N'Ada'), (2, N'grace@example.com', N'Grace'), (3, N'linus@example.com', N'Linus')`,
  'INSERT INTO suite_orders (id, customer_id, amount) VALUES (1, 1, 12.5), (2, 1, 7), (3, 2, 30)',
].join('\nGO\n');

/** A value of each type MSSQL-4 names, and what the grid shows: a few columns a query, so each is on screen. */
const VALUES: { name: string; sql: string; shown: string }[][] = [
  [
    { name: 'big', sql: 'CAST(9223372036854775807 AS bigint)', shown: '9223372036854775807' },
    {
      name: 'exact',
      sql: 'CAST(12345678901234567890.123456789012345678 AS decimal(38,18))',
      shown: '12345678901234567890.123456789012345678',
    },
    { name: 'cash', sql: 'CAST(922337203685477.5807 AS money)', shown: '922337203685477.5807' },
  ],
  [
    {
      name: 'stamp',
      sql: "CAST('2026-10-29 12:34:56.1234567' AS datetime2(7))",
      shown: '2026-10-29 12:34:56.1234567',
    },
    { name: 'clock', sql: "CAST('12:34:56.1234567' AS time(7))", shown: '12:34:56.1234567' },
    {
      name: 'zoned',
      sql: "CAST('2026-10-29 12:34:56.1234567 -09:30' AS datetimeoffset(7))",
      shown: '2026-10-29 12:34:56.1234567 -09:30',
    },
  ],
  [
    {
      name: 'guid',
      sql: "CAST('6F9619FF-8B86-D011-B42D-00C04FC964FF' AS uniqueidentifier)",
      shown: '6F9619FF-8B86-D011-B42D-00C04FC964FF',
    },
    { name: 'bytes', sql: 'CAST(0xDEADBEEF AS varbinary(4))', shown: '0xdeadbeef (4 B)' },
    { name: 'doc', sql: "CAST('<a>1</a>' AS xml)", shown: '<a>1</a>' },
    { name: 'variant', sql: 'CAST(42 AS sql_variant)', shown: '42' },
  ],
];

test.describe('against the test environment’s SQL Server', () => {
  const NAME = 'mssql-local';
  let server = { host: '', port: 0 };
  let password = '';
  /** Drops the test's database, once it is over. */
  let dropDatabase: (() => Promise<void>) | null = null;

  test.beforeAll(async () => {
    const env = await testEnv();
    const endpoint = env.PUBLIC_DATABASES.find((database) => database.service === env.MSSQL.service);
    try {
      password = env.testCredentials().mssqlPassword;
    } catch {
      password = ''; // no test/env/.env: no Docker environment
    }
    test.skip(
      !endpoint || password === '',
      'Needs the Docker environment (pnpm test:env:up): its SQL Server.',
    );
    if (endpoint) server = { host: endpoint.host, port: endpoint.port };
  });

  test.afterEach(async () => {
    const drop = dropDatabase;
    dropDatabase = null;
    await drop?.();
  });

  /** A connection as `sa`, encrypted without checking the test CA's certificate. */
  function connectionDraft(name: string, database: string, safeMode: SafeModeLevel = 'off'): ConnectionDraft {
    return draft('sqlserver', {
      name,
      safeMode,
      host: server.host,
      port: server.port,
      user: 'sa',
      database,
      ssl: { mode: 'require', caFile: null, certFile: null, keyFile: null },
      secrets: { dbPassword: password },
      secretPolicy: { dbPassword: 'store' },
    });
  }

  interface TestDatabase {
    name: string;
    /** The connection to `master`, safe mode off, that seeds the database and checks it. */
    adminId: string;
  }

  /** A fresh database with the fixture tables, dropped after the test. */
  async function freshDatabase(core: CoreClient): Promise<TestDatabase> {
    const name = (await testEnv()).testDatabaseName('e2e_mssql');
    const admin = await saveConnection(core, connectionDraft('mssql-admin', 'master'));
    await runSql(core, admin.id, `CREATE DATABASE [${name}]`, { sessionKey: 'tab:e2e-admin' });
    dropDatabase = async () => {
      // Every session goes first, the window's and the seeding one's, so none is left in the database.
      const { connections } = await core.connections.list();
      for (const { id } of connections) await core.connections.close({ id }).catch(() => undefined);
      await runSql(
        core,
        admin.id,
        `ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;\nDROP DATABASE [${name}]`,
        { sessionKey: 'tab:e2e-admin' },
      );
    };
    await runSql(core, admin.id, FIXTURE, { database: name });
    return { name, adminId: admin.id };
  }

  /** The rows of `sql` in the test's database, read through the admin connection. */
  function rowsOf(core: CoreClient, db: TestDatabase, sql: string): Promise<unknown[][]> {
    return querySql(core, db.adminId, sql, { database: db.name });
  }

  /** Saves a connection to `database` at `safeMode` and opens it in the window. */
  async function openSqlserver(
    page: Page,
    core: CoreClient,
    database: string,
    safeMode: SafeModeLevel = 'off',
  ): Promise<void> {
    await saveConnection(core, connectionDraft(NAME, database, safeMode));
    await reloadApp(page);
    await openSaved(page, NAME);
  }

  test(
    'paste a mssql:// URL, enter the password, connect, browse and query; the password shows nowhere',
    { tag: ['@MSSQL-1', '@MSSQL-2'], annotation: { type: 'os', description: 'Linux' } },
    async ({ page, core }) => {
      const db = await freshDatabase(core);
      const { welcome, explorer, grid, shell } = pagesFor(page);
      const form = await welcome.newConnection();
      await form.pasteUrl(
        `mssql://sa@${server.host}:${server.port}/master?encrypt=true&trustServerCertificate=true`,
      );
      await expect(form.selectedEngine()).toHaveAttribute('data-testid', 'connections.form.engine.sqlserver');
      await expect(form.field('host')).toHaveValue(server.host);
      await expect(form.field('port')).toHaveValue(String(server.port));
      await expect(form.field('user')).toHaveValue('sa');
      await expect(form.field('database')).toHaveValue('master');
      // trustServerCertificate=true: encrypted, with the certificate unchecked.
      await expect(form.tlsMode()).toHaveValue('require');
      await form.password(password);
      await form.fill({ database: db.name });
      await form.name(NAME);
      await expect(await form.test()).toContainText('Ready');
      await form.save();
      const { connections } = await core.connections.list();
      const saved = connections.find((connection) => connection.name === NAME);
      if (!saved) throw new Error('The saved connection is missing.');
      expect(saved.storedSecrets).toContain('dbPassword');

      await welcome.connect(NAME);
      await explorer.expectConnected(NAME);
      await explorer.filter('suite_');
      await expect(explorer.node('suite_customers')).toBeVisible();
      await expect(explorer.node('suite_orders')).toBeVisible();
      await explorer.open('suite_customers');
      await grid.waitForRows();
      await expect.poll(() => grid.cellText(0, 'name')).toBe('Ada');

      const editor = await newQuery(page);
      await editor.type('SELECT name FROM suite_customers WHERE id = 1');
      await editor.run();
      await expect.poll(() => shell.resultGrid().cellText(0, 'name')).toBe('Ada');

      await shell.openConsoleLog();
      await shell.openHistory();
      expect(await page.content()).not.toContain(password);
      expect(JSON.stringify(await core.history.search({ limit: 500 }))).not.toContain(password);
    },
  );

  test(
    'a script runs batch by batch on GO lines, with its PRINT notice, and cancel ends a batch within a second',
    { tag: ['@MSSQL-3', '@MSSQL-5'], annotation: { type: 'os', description: 'Linux' } },
    async ({ page, core }) => {
      const db = await freshDatabase(core);
      await openSqlserver(page, core, db.name);
      const { shell } = pagesFor(page);

      // The variable is the first batch's only. The comment on the GO line keeps completion from taking its Enter.
      const editor = await newQuery(page);
      await editor.type(
        [
          'DECLARE @id int = 1;',
          'SELECT name FROM suite_customers WHERE id = @id;',
          "PRINT N'suite notice';",
          'GO -- the second batch',
          'SELECT count(*) AS orders FROM suite_orders;',
        ].join('\n'),
      );
      await editor.runAll();
      await expect(shell.querySummary()).toContainText('Finished');
      const results = shell.resultTabs();
      await expect(results).toHaveCount(2);
      await results.first().click();
      await expect.poll(() => shell.resultGrid().cellText(0, 'name')).toBe('Ada');
      await results.nth(1).click();
      await expect.poll(() => shell.resultGrid().cellText(0, 'orders')).toBe('3');
      const messages = await shell.messages();
      await expect(messages).toHaveCount(2);
      await expect(messages.first()).toContainText('suite notice');

      // A batch that would wait a minute.
      const long = await newQuery(page);
      await long.type("WAITFOR DELAY '00:01:00'");
      await long.run();
      await expect(shell.queryProgress()).toBeVisible();
      const cancelled = Date.now();
      await page.keyboard.press('ControlOrMeta+.');
      await expect(shell.querySummary()).toContainText('Cancelled', { timeout: 5_000 });
      expect(Date.now() - cancelled).toBeLessThan(1_500);
    },
  );

  test(
    'values are exact: big numbers, money, times to 100 ns with their offset, GUIDs, binary, XML and sql_variant',
    { tag: ['@MSSQL-4'], annotation: { type: 'os', description: 'Linux' } },
    async ({ page, core }) => {
      await openSqlserver(page, core, 'master');
      const { shell } = pagesFor(page);
      for (const columns of VALUES) {
        const editor = await newQuery(page);
        await editor.type(`SELECT ${columns.map(({ name, sql }) => `${sql} AS ${name}`).join(', ')}`);
        await editor.run();
        for (const { name, shown } of columns)
          await expect.poll(() => shell.resultGrid().cellText(0, name)).toBe(shown);
      }
    },
  );

  test(
    'a DELETE without WHERE in a batch asks at confirm-destructive, and Cancel runs nothing',
    { tag: ['@MSSQL-3'], annotation: { type: 'os', description: 'Linux' } },
    async ({ page, core }) => {
      const db = await freshDatabase(core);
      await openSqlserver(page, core, db.name, 'confirmDestructive');
      const { reviewSql } = pagesFor(page);

      // One batch, which starts with a read: the gate classifies it by every statement in it.
      const editor = await newQuery(page);
      await editor.type('SELECT count(*) AS n FROM suite_orders;\nDELETE FROM suite_orders;');
      await editor.runAll();
      const statements = await reviewSql.statementTexts();
      expect(statements).toHaveLength(1);
      expect(statements[0]).toContain('SELECT count(*) AS n FROM suite_orders');
      expect(statements[0]).toContain('DELETE FROM suite_orders');
      await expect(reviewSql.root.getByTestId('safety.confirm.destructive')).toHaveCount(1);

      await reviewSql.cancel();
      expect(await rowsOf(core, db, 'SELECT count(*) AS n FROM suite_orders')).toEqual([[3]]);
    },
  );

  test(
    'a read-only connection reads, and refuses an UPDATE and dynamic SQL before sending them',
    { tag: ['@MSSQL-5', '@MSSQL-3'], annotation: { type: 'os', description: 'Linux' } },
    async ({ page, core }) => {
      const db = await freshDatabase(core);
      await openSqlserver(page, core, db.name, 'readOnly');
      const { shell, safety } = pagesFor(page);
      await expect(safety.statusLabel).toHaveText('Read-only');

      const read = await newQuery(page);
      await read.type('SELECT name FROM suite_customers WHERE id = 1');
      await read.run();
      await expect.poll(() => shell.resultGrid().cellText(0, 'name')).toBe('Ada');

      const update = await newQuery(page);
      await update.type("UPDATE suite_customers SET name = N'x' WHERE id = 1");
      await update.run();
      await expect(shell.queryRunError()).toContainText(/read-only/i);

      // EXEC of a string is dynamic SQL, which the gate can't read: it counts as a write.
      const dynamic = await newQuery(page);
      await dynamic.type("EXEC (N'DELETE FROM suite_orders')");
      await dynamic.run();
      await expect(shell.queryRunError()).toContainText(/read-only/i);

      expect(await rowsOf(core, db, 'SELECT name FROM suite_customers WHERE id = 1')).toEqual([['Ada']]);
      expect(await rowsOf(core, db, 'SELECT count(*) AS n FROM suite_orders')).toEqual([[3]]);
    },
  );

  test(
    'estimated and actual plans of a join show in the visual explain',
    { tag: ['@MSSQL-6'], annotation: { type: 'os', description: 'Linux' } },
    async ({ page, core }) => {
      const db = await freshDatabase(core);
      await openSqlserver(page, core, db.name);
      const { plan } = pagesFor(page);

      const editor = await newQuery(page);
      await editor.type(
        'SELECT c.name, o.amount FROM suite_customers c JOIN suite_orders o ON o.customer_id = c.id WHERE o.amount > 0',
      );
      await page.keyboard.press('ControlOrMeta+Alt+E');
      await plan.shown();
      await expect(plan.summary).toContainText('Plan only');
      await expect(plan.row('suite_customers').first()).toBeVisible();
      await expect(plan.row('suite_orders').first()).toBeVisible();

      await plan.analyze();
      await expect(plan.summary).toContainText('Analyzed');
      await expect(plan.row('suite_orders').first()).toBeVisible();
    },
  );
});
