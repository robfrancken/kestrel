import type { Page } from '@playwright/test';
import type { ConnectionConfig, ConnectionDraft } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

import { expect, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { saveConnection } from '../seed/connections';
import { querySql, runSql } from '../seed/fixtures';
import { testEnv } from '../seed/test-env';
import { newQuery } from './helpers';

// ClickHouse (WP 5.5, CH-1 to CH-6). The first test needs no server: plain HTTP to another computer is refused before
// anything is sent. The others run against the test environment's ClickHouse 26.8 (127.0.0.1:38123, plain HTTP to
// this computer, `pnpm test:env:up`), each in a database of its own, dropped after it, and are skipped without it.

test(
  'plain HTTP to another computer is refused before anything is sent, and a new connection verifies TLS',
  { tag: ['@CH-2'] },
  async ({ page }) => {
    const { welcome } = pagesFor(page);
    const form = await welcome.newConnection();
    await form.engine('clickhouse');
    await form.more();
    await expect(form.tlsMode()).toHaveValue('verify-full');
    await expect(form.body).toContainText('Through an SSH tunnel, enter the server’s HTTP port (8123).');
    await form.name('remote');
    await form.fill({ host: 'db.example.com', port: 8123 });
    await form.tls('disable');
    await form.test();
    await expect(form.testOutcome()).toContainText(
      'only for a server on this computer or inside an SSH tunnel',
    );
    await form.cancel();
  },
);

/** A saved connection as a draft: without what only the core sets. */
async function draftOf(core: CoreClient, id: string): Promise<ConnectionDraft> {
  const { order, storedSecrets, createdAt, updatedAt, lastUsedAt, ...draft } = await core.connections.get({
    id,
  });
  void [order, storedSecrets, createdAt, updatedAt, lastUsedAt];
  return draft;
}

test.describe('against the test environment’s ClickHouse server', () => {
  const NAME = 'clickhouse-local';
  let password = '';

  test.beforeAll(async () => {
    const env = await testEnv();
    try {
      await env.clickhouseQuery('SELECT 1');
    } catch {
      test.skip(true, 'Needs the Docker environment (pnpm test:env:up): its ClickHouse server.');
    }
    password = env.testCredentials().pgPassword;
  });

  /**
   * Fills the form from a pasted clickhouse:// URL and the password, saves it, seeds a database of its own, runs
   * `body` on it at safe mode `safeMode` and drops the database.
   */
  async function withConnection(
    page: Page,
    core: CoreClient,
    body: (connection: ConnectionConfig) => Promise<void>,
    safeMode: ConnectionDraft['safeMode'] = 'confirmDestructive',
  ): Promise<void> {
    const { welcome } = pagesFor(page);
    const { CLICKHOUSE_SERVER, testDatabaseName } = await testEnv();
    const database = testDatabaseName('e2e_ch');
    const form = await welcome.newConnection();
    await form.pasteUrl(
      `clickhouse://${CLICKHOUSE_SERVER.user}@${CLICKHOUSE_SERVER.host}:${CLICKHOUSE_SERVER.port}/default?secure=false`,
    );
    await expect(form.selectedEngine()).toHaveAttribute('data-testid', 'connections.form.engine.clickhouse');
    await expect(form.field('host')).toHaveValue(CLICKHOUSE_SERVER.host);
    await form.more();
    await expect(form.field('port')).toHaveValue(String(CLICKHOUSE_SERVER.port));
    await expect(form.tlsMode()).toHaveValue('disable');
    await form.password(password, 'store');
    await form.name(NAME);
    await expect(await form.test()).toContainText('Ready');
    await form.save();
    const { connections } = await core.connections.list();
    const saved = connections.find((connection) => connection.name === NAME);
    if (!saved) throw new Error('The saved connection is missing.');
    expect(saved.storedSecrets).toContain('dbPassword');
    await runSql(core, saved.id, `CREATE DATABASE ${database}`);
    try {
      await runSql(
        core,
        saved.id,
        `CREATE TABLE suite_customers (id UInt32, email String, name String) ENGINE = MergeTree ORDER BY id;
         INSERT INTO suite_customers (id, email, name) VALUES
           (1, 'ada@example.com', 'Ada'), (2, 'grace@example.com', 'Grace'), (3, 'linus@example.com', 'Linus');
         CREATE TABLE suite_orders (id UInt32, customer_id UInt32, amount Decimal(10, 2))
           ENGINE = MergeTree ORDER BY id;
         INSERT INTO suite_orders (id, customer_id, amount) VALUES (1, 1, 12.5), (2, 1, 7), (3, 2, 30)`,
        { database },
      );
      await body(await saveConnection(core, { ...(await draftOf(core, saved.id)), database, safeMode }));
    } finally {
      // The gate asks before a DROP at confirmDestructive, and seeding SQL never confirms: drop at safe mode off.
      await saveConnection(core, { ...(await draftOf(core, saved.id)), safeMode: 'off' });
      await runSql(core, saved.id, `DROP DATABASE IF EXISTS ${database}`, { database: 'default' });
    }
  }

  test(
    'paste a clickhouse:// URL, enter the password, connect, browse and stream a million rows',
    { tag: ['@CH-1', '@CH-3'], annotation: { type: 'os', description: 'Linux' } },
    async ({ page, core }) =>
      withConnection(page, core, async () => {
        const { welcome, explorer, shell } = pagesFor(page);
        await welcome.connect(NAME);
        await explorer.expectConnected(NAME);
        await expect(page.getByTestId('explorer.header.version')).toContainText('26.8');
        await explorer.filter('suite_');
        await expect(explorer.node('suite_customers')).toBeVisible();
        await expect(explorer.node('suite_orders')).toBeVisible();

        const editor = await newQuery(page);
        await editor.type('SELECT name FROM suite_customers WHERE id = 1');
        await editor.run();
        await expect.poll(() => shell.resultGrid().cellText(0, 'name')).toBe('Ada');

        // The rows stream in batches; the count is live while they arrive.
        const numbers = await newQuery(page);
        await numbers.type('SELECT number FROM numbers(1000000)');
        await numbers.run();
        await expect(shell.resultCount()).toContainText('1,000,000', { timeout: 30_000 });
        await expect(shell.querySummary()).toContainText('1,000,000 rows in');
      }),
  );

  test(
    'a table page says editing is off and why, with no Insert row; structure editing is columns and comments only',
    { tag: ['@CH-6'], annotation: { type: 'os', description: 'Linux' } },
    async ({ page, core }) =>
      withConnection(page, core, async (connection) => {
        const { welcome, explorer, grid, tableBrowser, structure } = pagesFor(page);
        await welcome.connect(NAME);
        await explorer.expectConnected(NAME);
        await explorer.filter('suite_');

        await explorer.open('suite_customers');
        await grid.waitForRows();
        await expect(tableBrowser.banner('asyncMutations')).toContainText('background mutations');
        await expect(tableBrowser.addRowButton()).toHaveCount(0);
        await expect(page.getByTestId('tableBrowser.toolbar.delete')).toHaveCount(0);

        await explorer.menu('suite_customers', 'structure.open');
        await structure.expectLoaded('suite_customers');
        for (const section of ['indexes', 'foreignKeys', 'constraints', 'triggers'])
          await expect(page.getByTestId(`structure.section.${section}`), section).toHaveCount(0);
        await expect(structure.field('column', 'id', 'pk')).toHaveCount(0);
        // An existing column changes only its comment: its type, nullability and default are mutations.
        await expect(structure.field('column', 'email', 'nullable')).toBeDisabled();
        await expect(structure.field('column', 'email', 'comment')).toBeEnabled();
        await expect(structure.field('column', 'email', 'drop')).toBeVisible();

        await structure.field('column', 'name', 'name').fill('full_name');
        await structure.field('column', 'email', 'comment').fill('Where receipts go');
        await structure.addColumn('note', 'String');
        const ddl = await structure.openReview();
        for (const fragment of [
          'RENAME COLUMN `name` TO `full_name`',
          'COMMENT COLUMN `email`',
          'ADD COLUMN `note`',
        ])
          expect(ddl).toContain(fragment);
        await structure.apply();
        expect(
          await querySql(
            core,
            connection.id,
            "SELECT name, comment FROM system.columns WHERE database = currentDatabase() AND table = 'suite_customers' ORDER BY position",
          ),
        ).toEqual([
          ['id', ''],
          ['email', 'Where receipts go'],
          ['full_name', ''],
          ['note', ''],
        ]);
      }),
  );

  test(
    'a mutation that deletes every row asks first; a read-only connection refuses an INSERT before sending it',
    { tag: ['@CH-5'], annotation: { type: 'os', description: 'Linux' } },
    async ({ page, core }) =>
      withConnection(page, core, async (connection) => {
        const { welcome, explorer, shell, reviewSql } = pagesFor(page);
        await welcome.connect(NAME);
        await explorer.expectConnected(NAME);

        const editor = await newQuery(page);
        await editor.type('ALTER TABLE suite_orders DELETE WHERE 1');
        await editor.run();
        await expect(reviewSql.root.getByTestId('safety.confirm.destructive')).toHaveCount(1);
        await reviewSql.cancel();
        expect(await querySql(core, connection.id, 'SELECT count() FROM suite_orders')).toEqual([[3]]);

        // Read-only, which an open connection takes at once: the server's readonly setting, and the gate before it.
        await saveConnection(core, { ...(await draftOf(core, connection.id)), safeMode: 'readOnly' });
        const insert = await newQuery(page);
        await insert.type("INSERT INTO suite_customers (id, email, name) VALUES (4, 'x@example.com', 'X')");
        await insert.run();
        await expect(shell.queryRunError()).toContainText(/read-only/i);
        expect(await querySql(core, connection.id, 'SELECT count() FROM suite_customers')).toEqual([[3]]);
      }),
  );

  test(
    'a long aggregate shows live progress, and cancel stops it within 2 s; the password shows nowhere',
    { tag: ['@CH-2', '@CH-3', '@CH-4'], annotation: { type: 'os', description: 'Linux' } },
    async ({ page, core }) =>
      withConnection(page, core, async (connection) => {
        const { welcome, explorer, shell, settings, network } = pagesFor(page);
        await welcome.connect(NAME);
        await explorer.expectConnected(NAME);

        // A trillion rows: minutes of work, bounded at 30 s on the server should cancel fail.
        const editor = await newQuery(page);
        await editor.type('SELECT count() FROM numbers_mt(1000000000000) SETTINGS max_execution_time = 30');
        await editor.run();
        await expect(shell.queryTab().getByTestId('query.run.progress')).toContainText('Read', {
          timeout: 10_000,
        });
        const cancelled = Date.now();
        await page.keyboard.press('ControlOrMeta+.');
        await expect(shell.querySummary()).toContainText('Cancelled', { timeout: 5_000 });
        expect(Date.now() - cancelled).toBeLessThan(2_000);
        // The server stopped it too.
        await expect
          .poll(
            () =>
              querySql(
                core,
                connection.id,
                "SELECT count() FROM system.processes WHERE query LIKE '%numbers_mt(1000000000000)%' AND query NOT LIKE '%system.processes%'",
              ),
            { timeout: 10_000 },
          )
          .toEqual([[0]]);

        // Every request went through the egress gate, to the connection's own host and port.
        await network.open(settings);
        expect((await network.entries()).map((entry) => entry.hostPort)).toContain('127.0.0.1:38123');

        await shell.openConsoleLog();
        await shell.openHistory();
        expect(await page.content()).not.toContain(password);
        expect(JSON.stringify(await core.history.search({ limit: 500 }))).not.toContain(password);
      }),
  );
});
