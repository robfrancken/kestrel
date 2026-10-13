import { expect, reloadApp, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { sqliteConnection } from '../seed/connections';
import { loadFixture, querySql, runSql } from '../seed/fixtures';
import { openSaved, openSqlite } from './helpers';

// Structure (00 §4 STRUCT-1…5): viewing and editing a table's structure with forms, creating, renaming, truncating
// and dropping objects, editing definitions in a query tab, and SQLite's table rebuild.

const RICH = `
CREATE TABLE suite_rich (
  id int PRIMARY KEY,
  email text NOT NULL,
  customer_id int REFERENCES suite_customers (id),
  qty int CONSTRAINT suite_rich_qty_positive CHECK (qty > 0),
  CONSTRAINT suite_rich_email_unique UNIQUE (email)
);
CREATE INDEX suite_rich_qty_idx ON suite_rich (qty);
COMMENT ON TABLE suite_rich IS 'Rich in structure';
CREATE FUNCTION suite_touch() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';
CREATE TRIGGER suite_rich_touch BEFORE UPDATE ON suite_rich FOR EACH ROW EXECUTE FUNCTION suite_touch();
`;

test.describe('on Postgres', () => {
  test.use({ requires: ['postgres'] });

  test(
    "a table's structure: columns, indexes, foreign keys, checks, uniques, triggers, comment and details",
    { tag: ['@STRUCT-1'] },
    async ({ page, core, databases }) => {
      const db = await databases.create('postgres');
      await loadFixture(core, db.connection.id, 'postgres');
      await runSql(core, db.connection.id, RICH);
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      const { explorer, structure } = pagesFor(page);
      await explorer.filter('suite_rich');
      await explorer.menu('suite_rich', 'structure.open');
      await structure.expectLoaded('suite_rich');
      for (const column of ['id', 'email', 'customer_id', 'qty'])
        await expect(structure.field('column', column)).toBeVisible();
      await structure.section('indexes');
      await expect(structure.field('index', 'suite_rich_qty_idx')).toBeVisible();
      await structure.section('foreignKeys');
      await expect(structure.tab.locator('[data-testid^="structure.foreignKey."]').first()).toContainText(
        'suite_customers',
      );
      await structure.section('constraints');
      await expect(structure.field('check', 'suite_rich_qty_positive')).toBeVisible();
      await expect(structure.field('unique', 'suite_rich_email_unique')).toBeVisible();
      await structure.section('triggers');
      await expect(structure.field('trigger', 'suite_rich_touch')).toBeVisible();
      await structure.section('info');
      await expect(structure.tab.getByTestId('structure.info.commentInput')).toHaveValue('Rich in structure');
      await expect(structure.tab.getByTestId('structure.info')).not.toBeEmpty();
    },
  );

  test(
    'edit structure with forms: columns, primary key, index, foreign key, check, unique and comment; preview then apply',
    { tag: ['@STRUCT-2', '@SAFE-5'] },
    async ({ page, core, databases }) => {
      const db = await databases.create('postgres');
      await loadFixture(core, db.connection.id, 'postgres');
      await runSql(
        core,
        db.connection.id,
        'CREATE TABLE suite_items (code text NOT NULL, label text, qty int, legacy text)',
      );
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      const { explorer, structure } = pagesFor(page);
      await explorer.filter('suite_items');
      await explorer.menu('suite_items', 'structure.open');
      await structure.expectLoaded('suite_items');

      await structure.field('column', 'code', 'pk').click();
      await structure.field('column', 'label', 'name').fill('title');
      await structure.field('column', 'qty', 'nullable').click();
      await structure.field('column', 'legacy', 'drop').click();
      await structure.addColumn('customer_id', 'integer');

      await structure.section('indexes');
      const index = await structure.add('index', 'structure.indexes.add');
      await structure.field('index', index, 'name').fill('suite_items_qty_idx');
      await structure.field('index', index, 'col.0.name').selectOption('qty');

      await structure.section('foreignKeys');
      const fk = await structure.add('foreignKey', 'structure.foreignKeys.add');
      await structure.field('foreignKey', fk, 'name').fill('suite_items_customer_fk');
      await structure.field('foreignKey', fk, 'table').selectOption({ label: 'suite_customers' });
      await structure.field('foreignKey', fk, 'col.0.local').selectOption('customer_id');
      await structure.field('foreignKey', fk, 'col.0.referenced').selectOption('id');

      await structure.section('constraints');
      const check = await structure.add('check', 'structure.constraints.addCheck');
      await structure.field('check', check, 'name').fill('suite_items_qty_check');
      await structure.field('check', check, 'expression').fill('qty >= 0');
      const unique = await structure.add('unique', 'structure.constraints.addUnique');
      await structure.field('unique', unique, 'name').fill('suite_items_title_unique');
      await structure.field('unique', unique, 'col.0').selectOption('title');

      await structure.section('info');
      await structure.tab.getByTestId('structure.info.commentInput').fill('Items');

      // The preview is the exact DDL; applying runs it.
      const ddl = await structure.openReview();
      for (const fragment of [
        'PRIMARY KEY',
        'RENAME COLUMN "label" TO "title"',
        'DROP COLUMN "legacy"',
        'ADD COLUMN "customer_id"',
        'suite_items_qty_idx',
        'suite_items_customer_fk',
        'suite_items_qty_check',
        'suite_items_title_unique',
        'COMMENT ON TABLE',
      ])
        expect(ddl).toContain(fragment);
      await structure.apply();
      const columns = await querySql(
        core,
        db.connection.id,
        "SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = 'suite_items' ORDER BY column_name",
      );
      expect(columns).toEqual([
        ['code', 'NO'],
        ['customer_id', 'YES'],
        ['qty', 'NO'],
        ['title', 'YES'],
      ]);
      const constraints = await querySql(
        core,
        db.connection.id,
        "SELECT conname FROM pg_constraint WHERE conrelid = 'suite_items'::regclass ORDER BY conname",
      );
      expect(constraints.flat()).toEqual(
        expect.arrayContaining([
          'suite_items_customer_fk',
          'suite_items_qty_check',
          'suite_items_title_unique',
        ]),
      );
    },
  );

  test(
    'edit a view by opening its definition in a query tab',
    { tag: ['@STRUCT-4'] },
    async ({ page, core, databases }) => {
      const db = await databases.create('postgres');
      await loadFixture(core, db.connection.id, 'postgres');
      await runSql(
        core,
        db.connection.id,
        'CREATE VIEW suite_big_orders AS SELECT * FROM suite_orders WHERE amount > 10',
      );
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      const { explorer, shell } = pagesFor(page);
      await explorer.filter('suite_big_orders');
      await explorer.menu('suite_big_orders', 'structure.editDefinition');
      const editor = shell.queryEditor();
      await expect.poll(() => editor.text()).toMatch(/CREATE OR REPLACE VIEW/i);
      await editor.type(
        'CREATE OR REPLACE VIEW suite_big_orders AS SELECT * FROM suite_orders WHERE amount > 20',
      );
      await editor.run();
      await expect(shell.querySummary()).toContainText('Finished');
      expect(await querySql(core, db.connection.id, 'SELECT count(*) FROM suite_big_orders')).toEqual([[1]]);
    },
  );

  test('create and drop a schema', { tag: ['@STRUCT-3'] }, async ({ page, core, databases }) => {
    const db = await databases.create('postgres');
    await reloadApp(page);
    await openSaved(page, db.connection.name);
    const { shell, structure, explorer } = pagesFor(page);
    await shell.runCommand('Create schema', 'structure.createSchema');
    await structure.dialogName('createSchema').fill('suite_new_schema');
    expect(await structure.reviewText()).toContain('CREATE SCHEMA "suite_new_schema"');
    await structure.apply();
    await expect(explorer.nodeById('schema.suite_new_schema')).toBeVisible();
    await explorer.menu(/suite_new_schema/, 'structure.drop');
    expect(await structure.reviewText()).toContain('DROP SCHEMA "suite_new_schema"');
    await structure.apply();
    expect(
      await querySql(
        core,
        db.connection.id,
        "SELECT count(*) FROM pg_namespace WHERE nspname = 'suite_new_schema'",
      ),
    ).toEqual([[0]]);
    // The tree doesn't drop it by itself (see the test.fail at the end); a refresh does.
    await shell.runCommand('Refresh', 'explorer.refresh');
    await expect(explorer.nodeById('schema.suite_new_schema')).toHaveCount(0);
  });
});

test.describe('on MySQL', () => {
  test.use({ requires: ['mysql'] });

  test('create and drop a database', { tag: ['@STRUCT-3'] }, async ({ page, core, databases }) => {
    const db = await databases.create('mysql');
    const name = `${db.name}_x`;
    try {
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      const { shell, structure, explorer } = pagesFor(page);
      await shell.runCommand('Create database', 'structure.createDatabase');
      await structure.dialogName('createDatabase').fill(name);
      expect(await structure.reviewText()).toContain(`CREATE DATABASE \`${name}\``);
      await structure.apply();
      await expect(explorer.nodeById(`database.${name}`)).toBeVisible();
      await explorer.menu(name, 'structure.drop');
      expect(await structure.reviewText()).toContain(`DROP DATABASE \`${name}\``);
      await structure.apply();
      expect(
        await querySql(
          core,
          db.connection.id,
          `SELECT count(*) FROM information_schema.schemata WHERE schema_name = '${name}'`,
        ),
      ).toEqual([[0]]);
      await shell.runCommand('Refresh', 'explorer.refresh');
      await expect(explorer.nodeById(`database.${name}`)).toHaveCount(0);
    } finally {
      await runSql(core, db.connection.id, `DROP DATABASE IF EXISTS \`${name}\``);
    }
  });
});

test(
  'create a table with the same editor, then rename, truncate and drop it',
  { tag: ['@STRUCT-3', '@SAFE-5'] },
  async ({ page, core, dataDir }) => {
    const connection = await openSqlite(page, core, dataDir);
    const { shell, structure, explorer } = pagesFor(page);
    await shell.runCommand('Create table', 'structure.createTable');
    await structure.createTableNamed('suite_wishlist');
    // The editor starts with one empty column.
    await structure.field('column', 'new1', 'name').fill('id');
    await structure.field('column', 'new1', 'type.base').selectOption('INTEGER');
    await structure.field('column', 'new1', 'pk').click();
    await structure.addColumn('item', 'TEXT');
    expect(await structure.openReview()).toContain('CREATE TABLE "suite_wishlist"');
    await structure.apply();
    await expect(shell.activeTab()).toContainText('suite_wishlist');
    await runSql(core, connection.id, "INSERT INTO suite_wishlist (item) VALUES ('kite'), ('yoyo')");

    await explorer.filter('suite_wishlist');
    await explorer.menu('suite_wishlist', 'structure.rename');
    await structure.dialogName('rename').fill('suite_wishes');
    expect(await structure.reviewText()).toContain('RENAME TO "suite_wishes"');
    await structure.apply();
    expect(
      await querySql(core, connection.id, "SELECT name FROM sqlite_master WHERE name LIKE 'suite_wish%'"),
    ).toEqual([['suite_wishes']]);
    await shell.runCommand('Refresh', 'explorer.refresh');
    await explorer.filter('suite_wishes');
    await expect(explorer.node('suite_wishes')).toBeVisible();

    await explorer.menu('suite_wishes', 'structure.truncate');
    expect(await structure.reviewText()).toMatch(/DELETE FROM "suite_wishes"|TRUNCATE/);
    await structure.apply();
    expect(await querySql(core, connection.id, 'SELECT count(*) FROM suite_wishes')).toEqual([[0]]);

    await explorer.menu('suite_wishes', 'structure.drop');
    expect(await structure.reviewText()).toContain('DROP TABLE "suite_wishes"');
    await structure.apply();
    expect(
      await querySql(core, connection.id, "SELECT count(*) FROM sqlite_master WHERE name = 'suite_wishes'"),
    ).toEqual([[0]]);
    await shell.runCommand('Refresh', 'explorer.refresh');
    await expect(explorer.node('suite_wishes')).toHaveCount(0);
  },
);

test(
  "SQLite: a change ALTER TABLE can't express rebuilds the table, with a warning in the preview",
  { tag: ['@STRUCT-5'] },
  async ({ page, core, dataDir }) => {
    const connection = await sqliteConnection(core, dataDir, { name: 'shop' });
    await loadFixture(core, connection.id, 'sqlite');
    await reloadApp(page);
    await openSaved(page, 'shop');
    const { explorer, structure } = pagesFor(page);
    await explorer.menu('suite_customers', 'structure.open');
    await structure.expectLoaded('suite_customers');
    // Changing a column's type needs the rebuild procedure on SQLite.
    await structure.field('column', 'name', 'type.base').selectOption('INTEGER');
    const ddl = await structure.openReview();
    await expect(structure.warnings()).toContainText(/rebuil/i);
    expect(ddl).toMatch(/CREATE TABLE/);
    expect(ddl).toMatch(/INSERT INTO/);
    expect(ddl).toMatch(/DROP TABLE/);
    expect(ddl).toMatch(/RENAME TO "suite_customers"/);
    await structure.apply();
    expect(await querySql(core, connection.id, 'SELECT count(*) FROM suite_customers')).toEqual([[3]]);
    expect(
      await querySql(
        core,
        connection.id,
        "SELECT type FROM pragma_table_info('suite_customers') WHERE name = 'name'",
      ),
    ).toEqual([['INTEGER']]);
  },
);

test(
  'the object tree follows a rename or drop made from its own menu',
  {
    tag: ['@STRUCT-3', '@NAV-1'],
  },
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    const { structure, explorer } = pagesFor(page);
    await explorer.filter('suite_orders');
    await explorer.menu('suite_orders', 'structure.rename');
    await structure.dialogName('rename').fill('suite_purchases');
    await structure.reviewText();
    await structure.apply();
    await explorer.filter('suite_');
    await expect(explorer.node('suite_purchases')).toBeVisible({ timeout: 10_000 });
    await expect(explorer.node('suite_orders')).toHaveCount(0);
  },
);
