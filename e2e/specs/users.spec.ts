import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { ConnectionConfig } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

import { expect, reloadApp, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import {
  databaseEndpoint,
  draft,
  mysqlConnection,
  postgresConnection,
  saveConnection,
} from '../seed/connections';
import { loadFixture, querySql, runSql, SqlError } from '../seed/fixtures';
import { openSaved } from './helpers';

// WP 5.11 (Users and privileges) against the real core and the Postgres 18 and MySQL 8.4 drivers. A read-only app
// account is made from the template and signs in from a connection of its own; its SELECT is then revoked on a
// production-tagged connection, which asks for the typed name; then it is dropped. Its password never shows in the
// console log or in the app's log files. Written for the daily dev run (it needs the Docker test environment).

/** The connection tagged production, so destructive changes ask for its typed name. */
async function asProduction(core: CoreClient, connection: ConnectionConfig): Promise<void> {
  const {
    order: _order,
    storedSecrets: _secrets,
    createdAt: _created,
    updatedAt: _updated,
    lastUsedAt: _used,
    ...rest
  } = await core.connections.get({ id: connection.id });
  void [_order, _secrets, _created, _updated, _used];
  await saveConnection(core, { ...rest, environment: 'production', safeMode: 'default' });
}

/** A connection that signs in as `user` with `password`: the new account, from outside the Users & roles tab. */
async function signInAs(
  core: CoreClient,
  engine: 'postgres' | 'mysql',
  database: string,
  user: string,
  password: string,
): Promise<ConnectionConfig> {
  const endpoint = await databaseEndpoint(engine);
  if (!endpoint) throw new Error(`No ${engine} endpoint.`);
  return saveConnection(
    core,
    draft(engine, {
      name: `as-${user}`,
      host: endpoint.host,
      port: endpoint.port,
      user,
      database,
      ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
      secrets: { dbPassword: password },
      secretPolicy: { dbPassword: 'store' },
    }),
  );
}

/** Whether the account can read the fixture's customers; false when the server refuses it. */
async function canRead(core: CoreClient, connectionId: string, table: string): Promise<boolean> {
  try {
    await querySql(core, connectionId, `SELECT count(*) FROM ${table}`);
    return true;
  } catch (error) {
    if (error instanceof SqlError) return false;
    throw error;
  }
}

/**
 * Drops a server-wide account a test made, whatever state the test left it in, through a fresh local connection (the
 * test's own may be tagged production by then).
 */
async function dropAccount(
  core: CoreClient,
  engine: 'postgres' | 'mysql',
  database: string,
  name: string,
): Promise<void> {
  const admin =
    engine === 'postgres' ? await postgresConnection(core, database) : await mysqlConnection(core);
  const statements =
    engine === 'postgres'
      ? [`DROP OWNED BY "${name}"`, `DROP ROLE IF EXISTS "${name}"`]
      : [`DROP USER IF EXISTS '${name}'@'%'`];
  for (const sql of statements)
    await runSql(core, admin.id, sql, { sessionKey: 'tab:e2e-users-cleanup' }).catch(() => undefined);
}

/** Every log file under the test's data folder, as one text. */
function logText(dataDir: string): string {
  const logs = path.join(dataDir, 'logs');
  return readdirSync(logs)
    .map((file) => readFileSync(path.join(logs, file), 'utf8'))
    .join('\n');
}

const ENGINES = [
  // Postgres: the preset grants CONNECT, USAGE on the schema and SELECT on every table in it; the matrix lists the
  // table's own grant, which is what the revoke takes away.
  {
    engine: 'postgres' as const,
    account: (suffix: string) => ({ name: `suite_ro_${suffix}` }),
    label: (name: string) => name,
    table: 'public.suite_customers',
    revokeRow: (database: string) => JSON.stringify(['object', database, 'public', 'suite_customers']),
  },
  // MySQL: the preset grants SELECT and SHOW VIEW on the database (`db.*`), the row the revoke takes SELECT from.
  {
    engine: 'mysql' as const,
    account: (suffix: string) => ({ name: `suite_ro_${suffix}`, host: '%' }),
    label: (name: string) => `${name}@%`,
    table: 'suite_customers',
    revokeRow: (database: string) => JSON.stringify(['database', database, null, null]),
  },
];

/** Accounts the running test made, dropped after it even when it fails. */
const cleanups: (() => Promise<void>)[] = [];
test.afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

for (const target of ENGINES) {
  test.describe(`on ${target.engine}`, () => {
    test.use({ requires: [target.engine] });

    test(
      'lists an account and its grants as the server has them',
      { tag: ['@USR-3'] },
      async ({ page, core, databases }) => {
        const db = await databases.create(target.engine);
        await loadFixture(core, db.connection.id, target.engine);
        const account = target.account(Date.now().toString(36));
        const label = target.label(account.name);
        cleanups.push(() => dropAccount(core, target.engine, db.name, account.name));
        await runSql(
          core,
          db.connection.id,
          target.engine === 'postgres'
            ? `CREATE ROLE "${account.name}" LOGIN; GRANT SELECT ON public.suite_customers TO "${account.name}"`
            : `CREATE USER '${account.name}'@'%'; GRANT SELECT ON \`${db.name}\`.* TO '${account.name}'@'%'`,
        );
        await reloadApp(page);
        await openSaved(page, db.connection.name);
        const { users } = pagesFor(page);
        await users.open();
        await users.select(label);
        await users.view('privileges');
        await expect(users.cell(target.revokeRow(db.name), 'SELECT')).toContainText('Granted');
        await expect(users.cell(target.revokeRow(db.name), 'INSERT')).not.toContainText('Granted');
      },
    );

    test(
      'a read-only app account from the template signs in and reads, loses SELECT on production, and is dropped',
      { tag: ['@USR-1', '@USR-2', '@USR-4'] },
      async ({ page, core, databases, dataDir }) => {
        const db = await databases.create(target.engine);
        await loadFixture(core, db.connection.id, target.engine);
        const suffix = Date.now().toString(36);
        const account = target.account(suffix);
        const label = target.label(account.name);
        const password = `Usr-${suffix}-Pa55word`;
        cleanups.push(() => dropAccount(core, target.engine, db.name, account.name));
        await reloadApp(page);
        await openSaved(page, db.connection.name);
        const { users, reviewSql, shell } = pagesFor(page);
        await users.open();

        // USR-1: the template stages the account and its grants; the review shows them, the password masked.
        await users.fromTemplate('readOnly', { ...account, password });
        const statements = await users.openReview();
        await expect(statements).toContainText(account.name);
        await expect(statements).toContainText('<password>');
        await expect(statements).not.toContainText(password);
        await users.apply();
        await expect(users.tray()).toBeHidden();
        await expect(users.row(label)).toBeVisible();

        const signedIn = await signInAs(core, target.engine, db.name, account.name, password);
        expect(await canRead(core, signedIn.id, target.table)).toBe(true);

        // USR-4: on production, a revoke asks for the typed name.
        await asProduction(core, db.connection);
        await reloadApp(page);
        await openSaved(page, db.connection.name);
        await users.open();
        await users.select(label);
        await users.view('privileges');
        await users.toggle(target.revokeRow(db.name), 'SELECT');
        await users.openReview();
        await users.apply();
        await expect(reviewSql.typedName()).toBeVisible();
        await reviewSql.confirm(db.connection.name);
        await expect(users.tray()).toBeHidden();
        expect(await canRead(core, signedIn.id, target.table)).toBe(false);

        // Dropped, again after the typed name.
        await users.select(label);
        await users.view('attributes');
        // Postgres: the role still holds CONNECT, USAGE and SELECT, which DROP OWNED revokes first.
        await users.drop({ dropOwned: true });
        await users.openReview();
        await users.apply();
        await reviewSql.confirm(db.connection.name);
        await expect(users.row(label)).toHaveCount(0);

        // USR-2: the password is in neither the console log nor the log files.
        await expect(shell.consoleEntries(password)).toHaveCount(0);
        expect(logText(dataDir)).not.toContain(password);
      },
    );
  });
}

test.describe('an account that can’t read mysql.user', () => {
  test.use({ requires: ['mysql'] });

  test('sees only itself, and the list says why', { tag: ['@USR-3'] }, async ({ page, core, databases }) => {
    const db = await databases.create('mysql');
    const suffix = Date.now().toString(36);
    const name = `suite_lim_${suffix}`;
    const password = `Lim-${suffix}-Pa55word`;
    cleanups.push(() => dropAccount(core, 'mysql', db.name, name));
    await runSql(
      core,
      db.connection.id,
      `CREATE USER '${name}'@'%' IDENTIFIED BY '${password}'; GRANT SELECT ON \`${db.name}\`.* TO '${name}'@'%'`,
    );
    const limited = await signInAs(core, 'mysql', db.name, name, password);
    await reloadApp(page);
    await openSaved(page, limited.name);
    const { users } = pagesFor(page);
    await users.open();
    await expect(page.getByTestId('users.list.limited')).toContainText('SELECT on mysql.user');
    await expect(page.getByTestId('users.list.row')).toHaveCount(1);
    await expect(users.row(`${name}@%`)).toBeVisible();
  });
});

test.describe('with the keyboard', () => {
  test.use({ requires: ['postgres'] });

  test(
    'keyboard only: the list, into the detail, across its views; light and dark screenshots',
    { tag: ['@USR-5'] },
    async ({ page, core, databases }, testInfo) => {
      const db = await databases.create('postgres');
      await loadFixture(core, db.connection.id, 'postgres');
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      const { users } = pagesFor(page);
      await users.open();

      await users.list.focus();
      await page.keyboard.press('Home');
      await expect(page.getByTestId('users.detail.tabs')).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('users.detail.attributes')).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await expect(page.getByTestId('users.detail.membership')).toBeFocused();

      await page.emulateMedia({ colorScheme: 'light' });
      await page.screenshot({ path: testInfo.outputPath('users-light.png') });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.screenshot({ path: testInfo.outputPath('users-dark.png') });
    },
  );
});
