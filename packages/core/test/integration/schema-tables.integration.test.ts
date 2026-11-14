import { afterEach, describe, expect, it } from 'vitest';

import { liveDatabase, server } from './live';

// schema.tables (WP 5.8 plan Task 3.2, ERD-2) against the shared Docker servers (`pnpm test:env:up`): composite,
// self-referencing, one-to-one and cross-scope foreign keys come back with their columns in key order and the right
// referencedSchema, and 300 tables load in under 2 s once the driver has Introspector.tables (WP 5.12 PR 4); until
// then the time is only printed. SQLite's case is in the unit suite (test/schema/tables.test.ts).

const TABLES = 300;
const BUDGET_MS = 2_000;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const discard = () => ({
  origin: 'editor' as const,
  signal: new AbortController().signal,
  batchSize: 100,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
});

const signal = () => new AbortController().signal;

for (const service of ['pg14', 'pg18', 'mysql84', 'mariadb118']) {
  describe(`schema.tables on ${service}`, () => {
    async function open() {
      const target = server(service);
      const live = await liveDatabase(target);
      cleanups.push(live.cleanup);
      const postgres = target.engine === 'postgres';
      /** Postgres: schema er_other of this database; MySQL and MariaDB: another database. */
      const other = postgres ? 'er_other' : `${live.database}_other`;
      const admin = await live.internals.connections.session('admin', 'tab:admin');
      const run = async (statements: string[]) => {
        const session = await live.internals.connections.session('db', 'tab:seed', {
          database: live.database,
        });
        for (const sql of statements) await session.execute(sql, discard());
      };
      if (postgres)
        await run([`CREATE SCHEMA ${other}`, `CREATE TABLE ${other}.er_ext (id integer PRIMARY KEY)`]);
      else {
        await admin.execute(`CREATE DATABASE \`${other}\``, discard());
        cleanups.push(async () => {
          await admin.execute(`DROP DATABASE IF EXISTS \`${other}\``, discard()).catch(() => undefined);
        });
        await admin.execute(`CREATE TABLE \`${other}\`.er_ext (id integer PRIMARY KEY)`, discard());
      }
      const scope = { database: live.database, schema: postgres ? 'public' : null };
      return { live, postgres, other, run, scope };
    }

    it(
      'reads composite, self-referencing, one-to-one and cross-scope keys in key order',
      { timeout: 120_000 },
      async () => {
        const { live, postgres, other, run, scope } = await open();
        const ext = postgres ? `${other}.er_ext` : `\`${other}\`.er_ext`;
        await run([
          'CREATE TABLE er_parent (a integer, b varchar(20), PRIMARY KEY (a, b))',
          'CREATE TABLE er_child (id integer PRIMARY KEY, pb varchar(20), pa integer, FOREIGN KEY (pa, pb) REFERENCES er_parent (a, b))',
          'CREATE TABLE er_tree (id integer PRIMARY KEY, parent_id integer, FOREIGN KEY (parent_id) REFERENCES er_tree (id))',
          'CREATE TABLE er_profile (child_id integer PRIMARY KEY, FOREIGN KEY (child_id) REFERENCES er_child (id))',
          `CREATE TABLE er_link (id integer PRIMARY KEY, ext_id integer, FOREIGN KEY (ext_id) REFERENCES ${ext} (id))`,
          'CREATE VIEW er_view AS SELECT id FROM er_child',
        ]);
        const { items, truncated } = await live.internals.schema.tables(
          'db',
          scope.database,
          scope.schema,
          signal(),
        );
        expect(truncated).toBe(false);
        expect(items.map((t) => t.ref.name).sort()).toEqual([
          'er_child',
          'er_link',
          'er_parent',
          'er_profile',
          'er_tree',
        ]);
        const keys = (name: string) => items.find((t) => t.ref.name === name)?.foreignKeys ?? [];
        const here = postgres ? 'public' : null;
        expect(keys('er_child')).toMatchObject([
          {
            columns: ['pa', 'pb'],
            referencedSchema: here,
            referencedTable: 'er_parent',
            referencedColumns: ['a', 'b'],
          },
        ]);
        expect(keys('er_tree')).toMatchObject([
          {
            columns: ['parent_id'],
            referencedSchema: here,
            referencedTable: 'er_tree',
            referencedColumns: ['id'],
          },
        ]);
        expect(keys('er_profile')).toMatchObject([{ columns: ['child_id'], referencedTable: 'er_child' }]);
        expect(keys('er_link')).toMatchObject([
          {
            columns: ['ext_id'],
            referencedSchema: other,
            referencedTable: 'er_ext',
            referencedColumns: ['id'],
          },
        ]);
        // schema.tables filled the per-table cache: schema.table of the same table answers the same.
        const child = items.find((t) => t.ref.name === 'er_child');
        if (child) expect(await live.internals.schema.table(child.ref)).toEqual(child);
      },
    );

    it(
      `loads ${TABLES} tables, each with a foreign key, in under 2 s with the driver's bulk read`,
      { timeout: 600_000 },
      async () => {
        const { live, run, scope } = await open();
        const statements: string[] = [];
        for (let i = 0; i < TABLES; i++)
          statements.push(
            i === 0
              ? 'CREATE TABLE t_0 (id integer PRIMARY KEY, name varchar(100))'
              : `CREATE TABLE t_${i} (id integer PRIMARY KEY, name varchar(100), parent_id integer, FOREIGN KEY (parent_id) REFERENCES t_${i - 1} (id))`,
          );
        await run(statements);
        live.internals.schema.refresh('db', {});
        const meta = await live.internals.connections.session('db', 'meta', { database: live.database });
        const bulk = meta.driver.introspector.tables !== undefined;
        const started = performance.now();
        const { items } = await live.internals.schema.tables('db', scope.database, scope.schema, signal());
        const elapsed = performance.now() - started;
        console.info(
          `schema.tables of ${TABLES} tables on ${service} (${bulk ? 'bulk' : 'one by one'}): ${Math.round(elapsed)} ms`,
        );
        expect(items.filter((t) => t.ref.name.startsWith('t_'))).toHaveLength(TABLES);
        expect(items.filter((t) => t.foreignKeys.length === 1)).toHaveLength(TABLES - 1);
        if (bulk) expect(elapsed).toBeLessThan(BUDGET_MS);
      },
    );
  });
}
