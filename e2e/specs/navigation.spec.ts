import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { expect, reloadApp, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { sqliteConnection } from '../seed/connections';
import { loadFixture, runSql } from '../seed/fixtures';
import { openSaved, recordClipboard, userFolder } from './helpers';

// Navigation (00 §4 NAV-1…5): the object tree, Open Anything, object context menus, Show DDL, and switching the
// database and visible schemas.

/** Every kind of object NAV-1 and NAV-4 name, on top of the fixture tables. */
const POSTGRES_OBJECTS = `
CREATE TABLE suite_events (id int NOT NULL, at date NOT NULL) PARTITION BY RANGE (at);
CREATE TABLE suite_events_2026 PARTITION OF suite_events FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
CREATE VIEW suite_big_orders AS SELECT * FROM suite_orders WHERE amount > 10;
CREATE MATERIALIZED VIEW suite_order_totals AS SELECT customer_id, sum(amount) AS total FROM suite_orders GROUP BY customer_id;
CREATE FUNCTION suite_double(x int) RETURNS int LANGUAGE sql AS 'SELECT x * 2';
CREATE PROCEDURE suite_noop() LANGUAGE sql AS 'SELECT 1';
CREATE SEQUENCE suite_counter;
CREATE TYPE suite_mood AS ENUM ('ok', 'meh');
CREATE FUNCTION suite_touch() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';
CREATE TRIGGER suite_orders_touch BEFORE UPDATE ON suite_orders FOR EACH ROW EXECUTE FUNCTION suite_touch();
CREATE SCHEMA suite_other;
CREATE TABLE suite_other.suite_elsewhere (id int PRIMARY KEY);
`;

test.describe('on Postgres', () => {
  test.use({ requires: ['postgres'] });

  test(
    'the tree shows every kind of object, Show DDL works for each, context menus have every action',
    { tag: ['@NAV-1', '@NAV-3', '@NAV-4'] },
    async ({ page, core, databases }) => {
      const { explorer, shell } = pagesFor(page);
      const db = await databases.create('postgres');
      await loadFixture(core, db.connection.id, 'postgres');
      await runSql(core, db.connection.id, POSTGRES_OBJECTS);
      await reloadApp(page);
      await openSaved(page, db.connection.name);

      const objects: [string, string][] = [
        ['suite_customers', 'CREATE TABLE'],
        ['suite_events_2026', 'CREATE TABLE'],
        ['suite_big_orders', 'CREATE'],
        ['suite_order_totals', 'MATERIALIZED VIEW'],
        ['suite_double', 'FUNCTION'],
        ['suite_noop', 'PROCEDURE'],
        ['suite_orders_touch', 'TRIGGER'],
        ['suite_counter', 'SEQUENCE'],
      ];
      for (const [name, ddl] of objects) {
        await explorer.filter(name);
        await expect(explorer.node(name)).toBeVisible();
        await explorer.menu(name, 'explorer.showDdl');
        await expect(explorer.ddlText()).toContainText(ddl, { timeout: 20_000 });
        await expect(explorer.ddlText()).toContainText(name);
      }
      // Types are listed too.
      await explorer.filter('suite_mood');
      await expect(explorer.node('suite_mood')).toBeVisible();
      expect(await shell.tabs().count()).toBeGreaterThanOrEqual(objects.length);

      // A table's menu has every action of NAV-3.
      await explorer.filter('suite_customers');
      await explorer.openMenu('suite_customers');
      for (const command of [
        'tableBrowser.open',
        'structure.open',
        'query.newTab',
        'explorer.showDdl',
        'explorer.copyName',
        'transfer.export',
        'transfer.importCsv',
        'structure.truncate',
        'structure.drop',
        'structure.rename',
        'explorer.refresh',
      ])
        await expect(explorer.menuItem(command).first(), command).toBeVisible();
      await page.keyboard.press('Escape');

      // Copy name, and refresh shows an object created outside the app.
      const copied = await recordClipboard(page);
      await explorer.menu('suite_customers', 'explorer.copyName');
      await expect.poll(copied).toContain('suite_customers');
      await runSql(core, db.connection.id, 'CREATE TABLE suite_late (id int)');
      await explorer.filter('');
      await explorer.menu('public', 'explorer.refresh');
      await explorer.filter('suite_late');
      await expect(explorer.node('suite_late')).toBeVisible();
    },
  );

  test(
    'switch the database with Mod+Shift+O, and hide a schema',
    { tag: ['@NAV-5'] },
    async ({ page, core, databases }) => {
      const { explorer } = pagesFor(page);
      const db = await databases.create('postgres');
      await runSql(core, db.connection.id, POSTGRES_OBJECTS.split('\n').slice(-3).join('\n'));
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      await expect(explorer.database()).toContainText(db.name);

      // Schemas load when expanded.
      await explorer.expand('suite_other');
      await expect(explorer.node('suite_elsewhere')).toBeVisible();
      await explorer.toggleSchema('suite_other');
      await expect(explorer.nodeById('schema.suite_other')).toHaveCount(0);

      await explorer.switchDatabase('postgres');
      await expect(explorer.database()).toContainText('postgres');
    },
  );
});

test(
  'a 10,000-table SQLite database: the tree stays virtualized and the filter finds one table',
  { tag: ['@NAV-1'] },
  async ({ page, core, pick }) => {
    // Slow on a busy machine: in the dev run of 2026-10-20, writing the 10,000 tables took 51 s, and the open 6.5 s,
    // more than the 5 s an expect waits (ROB-135). The open and the tree's first listing get longer.
    test.slow();
    const loaded = { timeout: 30_000 };
    const file = path.join(userFolder(), 'huge.sqlite');
    const db = new DatabaseSync(file);
    db.exec('BEGIN');
    for (let i = 0; i < 10_000; i++)
      db.exec(`CREATE TABLE t_${String(i).padStart(5, '0')} (id INTEGER PRIMARY KEY)`);
    db.exec('COMMIT');
    db.close();
    await sqliteConnection(core, pick, { name: 'huge', file });
    await reloadApp(page);
    const { welcome, explorer } = pagesFor(page);
    await welcome.connect('huge');
    await expect(explorer.connectionName).toHaveText('huge', loaded);
    await expect(explorer.node('t_00000')).toBeVisible(loaded);
    expect(await explorer.tree.getByRole('treeitem').count()).toBeLessThan(500);
    await explorer.filter('t_09999');
    await expect(explorer.node('t_09999')).toBeVisible();
    await expect(explorer.tree.getByRole('treeitem').filter({ hasText: /^t_0/ })).toHaveCount(1);
  },
);

test(
  'Open Anything finds tables, saved queries, connections and commands by fuzzy search',
  { tag: ['@NAV-2'] },
  async ({ page, core, pick }) => {
    const { openAnything, shell, tableBrowser } = pagesFor(page);
    const connection = await sqliteConnection(core, pick, { name: 'shop' });
    await loadFixture(core, connection.id, 'sqlite');
    await core.savedQueries.save({
      query: {
        name: 'Top customers',
        folderId: null,
        connectionId: null,
        order: 0,
        sql: 'SELECT * FROM suite_customers',
      },
    });
    await sqliteConnection(core, pick, { name: 'warehouse' });
    await reloadApp(page);
    await openSaved(page, 'shop');

    // A table, fuzzily.
    await openAnything.open();
    await openAnything.search('suord');
    await expect(openAnything.items('suite_orders').first()).toBeVisible();
    await page.keyboard.press('Enter');
    await tableBrowser.expectOpen();
    await expect(shell.activeTab()).toContainText('suite_orders');

    // A saved query and a connection.
    await openAnything.open();
    await openAnything.search('top cust');
    await expect(openAnything.items('Top customers')).toHaveCount(1);
    await openAnything.search('wareh');
    await expect(openAnything.items('warehouse').first()).toBeVisible();
    // Commands: ">" switches to the palette.
    await openAnything.search('>');
    await expect(shell.paletteInput).toBeVisible();
  },
);
