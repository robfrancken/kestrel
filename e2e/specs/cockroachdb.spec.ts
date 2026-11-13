import { existsSync } from 'node:fs';

import type { Page } from '@playwright/test';
import type { ConnectionConfig } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

import { expect, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { saveConnection } from '../seed/connections';
import { querySql, runSql } from '../seed/fixtures';
import { testEnv } from '../seed/test-env';
import { newQuery } from './helpers';

// CockroachDB (00 §4 PGC-1, PGC-2, PGC-3 and PGC-5, WP 5.6) against the test environment's secure single node
// (cockroachdb/cockroach:v25.4.18 on 127.0.0.1:36257, in the `cockroachdb` compose profile of `pnpm test:env:up`), in
// a database of its own per test, dropped after it. Skipped without the node. Amazon Redshift has no such server: its live check
// is the manual one (e2e/manual-checks.yaml, PGC-4).

test.describe('against the test environment’s CockroachDB node', () => {
  const NAME = 'crdb-local';
  let password = '';

  test.beforeAll(async () => {
    const env = await testEnv();
    test.skip(
      !existsSync(env.cockroachCaFile()),
      'Needs the Docker environment (pnpm test:env:up): its CockroachDB node.',
    );
    password = env.testCredentials().pgPassword;
  });

  /**
   * Fills the form from a pasted cockroachdb:// URL and the password, saves it, seeds a database of its own, runs
   * `body` on it and drops the database.
   */
  async function withConnection(
    page: Page,
    core: CoreClient,
    body: (connection: ConnectionConfig) => Promise<void>,
  ): Promise<void> {
    const { welcome } = pagesFor(page);
    const { COCKROACH_SERVER, testDatabaseName } = await testEnv();
    const database = testDatabaseName('e2e_crdb');
    const form = await welcome.newConnection();
    await form.pasteUrl(
      `cockroachdb://${COCKROACH_SERVER.user}@${COCKROACH_SERVER.host}:${COCKROACH_SERVER.port}/defaultdb?sslmode=require`,
    );
    await expect(form.selectedEngine()).toHaveAttribute('data-testid', 'connections.form.engine.cockroachdb');
    await form.more();
    await expect(form.field('port')).toHaveValue(String(COCKROACH_SERVER.port));
    await expect(form.tlsMode()).toHaveValue('require');
    await form.password(password, 'store');
    await form.name(NAME);
    await expect(await form.test()).toContainText('Ready');
    await form.save();
    const { connections } = await core.connections.list();
    const saved = connections.find((connection) => connection.name === NAME);
    if (!saved) throw new Error('The saved connection is missing.');
    await runSql(core, saved.id, `CREATE DATABASE ${database}`);
    try {
      await runSql(
        core,
        saved.id,
        `CREATE TABLE suite_log (message STRING NOT NULL);
       INSERT INTO suite_log (message) VALUES ('first'), ('second');
       CREATE TABLE suite_items (id INT8 PRIMARY KEY, name STRING NOT NULL);
       INSERT INTO suite_items (id, name) VALUES (1, 'Ada'), (2, 'Grace')`,
        { database },
      );
      // The gate asks before a destructive statement here, whatever the environment's default.
      const {
        order: _order,
        storedSecrets: _secrets,
        createdAt: _created,
        updatedAt: _updated,
        lastUsedAt: _used,
        ...draft
      } = await core.connections.get({ id: saved.id });
      void [_order, _secrets, _created, _updated, _used];
      await body(await saveConnection(core, { ...draft, database, safeMode: 'confirmDestructive' }));
    } finally {
      // The gate asks before a DROP at confirmDestructive, and seeding SQL never confirms: drop at safe mode off.
      const { order, storedSecrets, createdAt, updatedAt, lastUsedAt, ...current } =
        await core.connections.get({
          id: saved.id,
        });
      void [order, storedSecrets, createdAt, updatedAt, lastUsedAt];
      await saveConnection(core, { ...current, safeMode: 'off' });
      await runSql(core, saved.id, `DROP DATABASE IF EXISTS ${database} CASCADE`, { database: 'defaultdb' });
    }
  }

  test(
    'paste a cockroachdb:// URL, connect, browse a table without a key, and see the gate ask before a hidden DELETE',
    { tag: ['@PGC-1', '@PGC-2', '@PGC-5'], annotation: { type: 'os', description: 'Linux' } },
    async ({ page, core }) =>
      withConnection(page, core, async (connection) => {
        const { welcome, explorer, grid, tableBrowser, reviewSql } = pagesFor(page);
        await welcome.connect(NAME);
        await explorer.expectConnected(NAME);
        await expect(page.getByTestId('explorer.header.version')).toContainText('CockroachDB');

        // CockroachDB gives a table without a key a hidden rowid key: it stays hidden, and the table isn't editable.
        await explorer.filter('suite_');
        await explorer.open('suite_log');
        await grid.waitForRows();
        expect(await grid.columns()).toEqual(['message']);
        await expect(tableBrowser.banner('noKey')).toBeVisible();

        // A DELETE inside a statement source is a destructive write, not a read.
        const editor = await newQuery(page);
        await editor.type('SELECT * FROM [DELETE FROM suite_items RETURNING id]');
        await editor.run();
        await expect(reviewSql.root.getByTestId('safety.confirm.destructive')).toHaveCount(1);
        await reviewSql.cancel();
        expect(await querySql(core, connection.id, 'SELECT count(*) FROM suite_items')).toEqual([[2]]);
      }),
  );

  test(
    'a plan shows as a tree, and a running pg_sleep is cancelled from the Activity tab',
    { tag: ['@PGC-3'], annotation: { type: 'os', description: 'Linux' } },
    async ({ page, core }) =>
      withConnection(page, core, async (connection) => {
        const { welcome, explorer, plan, activity, confirm: ask } = pagesFor(page);
        await welcome.connect(NAME);
        await explorer.expectConnected(NAME);

        const editor = await newQuery(page);
        await editor.type("SELECT * FROM suite_items WHERE name = 'Ada'");
        await page.keyboard.press('ControlOrMeta+Alt+E');
        await plan.shown();
        await expect(plan.row(/^(Read|Look up) /)).not.toHaveCount(0);
        await expect(plan.summary).toContainText('Estimated, without running it');

        // Another session sleeps; cancelling its query from the Activity tab stops it well before its 30 s.
        const started = Date.now();
        const sleeping = runSql(core, connection.id, 'SELECT pg_sleep(30)', {
          sessionKey: 'tab:sleeper',
          timeoutMs: 60_000,
        }).then(
          () => 'finished' as const,
          () => 'stopped' as const,
        );
        await activity.open();
        await activity.row('pg_sleep').click();
        await activity.action('cancelQuery').click();
        await ask.confirm();
        const confirm = page.getByTestId('safety.confirm.confirm');
        if (await confirm.isVisible({ timeout: 2000 }).catch(() => false)) await confirm.click();
        expect(await sleeping).toBe('stopped');
        expect(Date.now() - started).toBeLessThan(25_000);
        await expect(activity.row('pg_sleep')).toHaveCount(0, { timeout: 10_000 });
      }),
  );
});
