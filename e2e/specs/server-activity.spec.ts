import type { Page } from '@playwright/test';
import type { ConnectionConfig } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

import { expect, reloadApp, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { saveConnection } from '../seed/connections';
import type { TestDatabases } from '../seed/databases';
import { loadFixture, plainCell, querySql, runSql } from '../seed/fixtures';
import { openSaved } from './helpers';

// WP 5.10 (Server activity) against the real core and the Postgres driver; MySQL and MariaDB show the same chain
// (ACT-1, WP 5.10 PR 3). Two other saved connections to the same database stand in for other clients: `holder` keeps
// row 1 of suite_customers locked in an open transaction and `waiter` waits for it, so their sessions are never the
// app connection's own. The app's connection is tagged production: cancelling asks, ending a session asks for the
// typed name. Written for the daily dev run (it needs the Docker test environment).

/** A copy of `connection` under another name: another client of the same database. */
async function another(
  core: CoreClient,
  connection: ConnectionConfig,
  name: string,
): Promise<ConnectionConfig> {
  const {
    id: _id,
    order: _order,
    storedSecrets: _secrets,
    createdAt: _created,
    updatedAt: _updated,
    lastUsedAt: _used,
    ...draft
  } = await core.connections.get({ id: connection.id });
  void [_id, _order, _secrets, _created, _updated, _used];
  return saveConnection(core, { ...draft, name, environment: 'development', safeMode: 'off' });
}

/** The holder's open transaction and the waiter's blocked UPDATE; the waiter's run settles when it stops waiting. */
async function blockedPair(core: CoreClient, connection: ConnectionConfig) {
  const holder = await another(core, connection, 'holder');
  const waiter = await another(core, connection, 'waiter');
  await runSql(core, holder.id, "BEGIN; UPDATE suite_customers SET name = 'holder' WHERE id = 1", {
    sessionKey: 'tab:holder',
  });
  const waiting = runSql(core, waiter.id, "UPDATE suite_customers SET name = 'waiter' WHERE id = 1", {
    sessionKey: 'tab:waiter',
    timeoutMs: 60_000,
  }).then(
    () => 'done' as const,
    () => 'stopped' as const,
  );
  return { holder, waiter, waiting };
}

async function asProduction(core: CoreClient, connection: ConnectionConfig): Promise<void> {
  const {
    order: _order,
    storedSecrets: _secrets,
    createdAt: _created,
    updatedAt: _updated,
    lastUsedAt: _used,
    ...draft
  } = await core.connections.get({ id: connection.id });
  void [_order, _secrets, _created, _updated, _used];
  await saveConnection(core, { ...draft, environment: 'production', safeMode: 'default' });
}

/** The backend id of the holder's session, asked on that session (its open transaction stays open). */
async function holderId(
  core: CoreClient,
  holder: ConnectionConfig,
  engine: 'postgres' | 'mysql' | 'mariadb',
): Promise<string> {
  const sql = engine === 'postgres' ? 'SELECT pg_backend_pid()' : 'SELECT CONNECTION_ID()';
  const [outcome] = await runSql(core, holder.id, sql, { sessionKey: 'tab:holder' });
  return String(plainCell(outcome?.rows?.[0]?.[0] ?? null));
}

/** ACT-1 on `engine`: the waiter sits under the holder, and the Locks view shows the lock it waits for. */
async function showsTheChain(
  engine: 'postgres' | 'mysql' | 'mariadb',
  { page, core, databases }: { page: Page; core: CoreClient; databases: TestDatabases },
): Promise<void> {
  const db = await databases.create(engine);
  await loadFixture(core, db.connection.id, engine);
  const { waiting, holder } = await blockedPair(core, db.connection);
  const heldId = await holderId(core, holder, engine);
  await reloadApp(page);
  await openSaved(page, db.connection.name);
  const { activity } = pagesFor(page);
  await activity.open();

  // MySQL shows no statement for an idle thread, so the holder is found by its id.
  const held = activity.rowById(heldId);
  const blocked = activity.row("SET name = 'waiter'");
  await expect(held).toHaveAttribute('aria-level', '1');
  await expect(blocked).toHaveAttribute('aria-level', '2');
  await expect(blocked).toContainText('Waiting');

  await activity.view('locks');
  await expect(page.getByTestId('serverActivity.locks.row').filter({ hasText: 'Waiting' })).not.toHaveCount(
    0,
  );

  await runSql(core, holder.id, 'ROLLBACK', { sessionKey: 'tab:holder' });
  expect(await waiting).toBe('done');
}

test.describe('on Postgres', () => {
  test.use({ requires: ['postgres'] });

  test(
    'shows the waiting session under the session holding its lock, and their locks',
    { tag: ['@ACT-1'] },
    ({ page, core, databases }) => showsTheChain('postgres', { page, core, databases }),
  );

  test(
    'on production, cancels the waiting query, then ends the holding session after the typed name',
    { tag: ['@ACT-2'] },
    async ({ page, core, databases }) => {
      const db = await databases.create('postgres');
      await loadFixture(core, db.connection.id, 'postgres');
      await asProduction(core, db.connection);
      const { waiting } = await blockedPair(core, db.connection);
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      const { activity, reviewSql, confirm } = pagesFor(page);
      await activity.open();

      await activity.row("SET name = 'waiter'").click();
      await activity.action('cancelQuery').click();
      // The app asks first at every safety level; on production the gate asks too.
      await confirm.confirm();
      await expect(page.getByTestId('safety.confirm.processSession')).toContainText('Session');
      await expect(reviewSql.typedName()).toHaveCount(0);
      await page.getByTestId('safety.confirm.confirm').click();
      expect(await waiting).toBe('stopped');

      await activity.row("SET name = 'holder'").click();
      await activity.action('endSession').click();
      await expect(page.getByTestId('safety.confirm.confirm')).toHaveText('End session');
      await expect(page.getByTestId('safety.confirm.confirm')).toBeDisabled();
      await reviewSql.confirm(db.connection.name);
      await expect(activity.row("SET name = 'holder'")).toHaveCount(0);
      // The server rolled the holder's transaction back.
      expect(
        await querySql(core, db.connection.id, 'SELECT name FROM suite_customers WHERE id = 1'),
      ).not.toEqual([['holder']]);
    },
  );

  test(
    'auto-refresh shows a session ending without a manual refresh',
    { tag: ['@ACT-3'] },
    async ({ page, core, databases }) => {
      const db = await databases.create('postgres');
      await loadFixture(core, db.connection.id, 'postgres');
      const { holder, waiting } = await blockedPair(core, db.connection);
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      const { activity } = pagesFor(page);
      await activity.open();
      await expect(activity.interval()).toHaveValue('0');
      await activity.interval().selectOption('2');
      await expect(activity.row("SET name = 'waiter'")).toBeVisible();

      await runSql(core, holder.id, 'ROLLBACK', { sessionKey: 'tab:holder' });
      expect(await waiting).toBe('done');
      // Without a click: the next poll no longer lists a waiting session.
      await expect(activity.row('Waiting')).toHaveCount(0, { timeout: 10_000 });
    },
  );

  test(
    'shows the server status and settings, and plans the waiting statement in a query tab',
    { tag: ['@ACT-4'] },
    async ({ page, core, databases }) => {
      const db = await databases.create('postgres');
      await loadFixture(core, db.connection.id, 'postgres');
      const { holder, waiting } = await blockedPair(core, db.connection);
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      const { activity, plan } = pagesFor(page);
      await activity.open();

      await activity.row("SET name = 'waiter'").click();
      await activity.action('explain').click();
      await plan.shown();
      await expect(plan.summary).toContainText('Estimated, without running it');

      // The query tab took the screen; the palette brings the activity tab back.
      await activity.open();
      await activity.view('server');
      await expect(page.getByTestId('serverActivity.server.version')).toContainText('PostgreSQL');
      await expect(
        page.getByTestId('serverActivity.variables.row').filter({ hasText: 'work_mem' }),
      ).toBeVisible();

      await runSql(core, holder.id, 'ROLLBACK', { sessionKey: 'tab:holder' });
      expect(await waiting).toBe('done');
    },
  );

  test(
    'keyboard only: walks the chain and opens the cancel confirmation; light and dark screenshots',
    { tag: ['@ACT-5'] },
    async ({ page, core, databases }, testInfo) => {
      const db = await databases.create('postgres');
      await loadFixture(core, db.connection.id, 'postgres');
      const { holder, waiting } = await blockedPair(core, db.connection);
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      const { activity } = pagesFor(page);
      await activity.open();
      await expect(activity.row("SET name = 'waiter'")).toBeVisible();

      await activity.tree.focus();
      await page.keyboard.press('Home');
      await page.keyboard.press('ArrowDown');
      await expect(activity.detail).toContainText("SET name = 'waiter'");
      await page.keyboard.press('ArrowLeft');
      await expect(activity.detail).toContainText("SET name = 'holder'");
      await page.keyboard.press('ControlOrMeta+.');
      await page.getByTestId('shell.dialog.confirm').click();
      await expect(page.getByTestId('safety.confirm.dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('safety.confirm.dialog')).toBeHidden();

      await page.emulateMedia({ colorScheme: 'light' });
      await page.screenshot({ path: testInfo.outputPath('server-activity-light.png') });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.screenshot({ path: testInfo.outputPath('server-activity-dark.png') });

      await runSql(core, holder.id, 'ROLLBACK', { sessionKey: 'tab:holder' });
      expect(await waiting).toBe('done');
    },
  );
});

for (const [engine, name] of [
  ['mysql', 'MySQL'],
  ['mariadb', 'MariaDB'],
] as const)
  test.describe(`on ${name}`, () => {
    test.use({ requires: [engine] });

    test(
      'shows the waiting session under the session holding its lock, and their locks',
      { tag: ['@ACT-1'] },
      ({ page, core, databases }) => showsTheChain(engine, { page, core, databases }),
    );
  });
