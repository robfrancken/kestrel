import type { ObjectRef } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectSqlite, type SqliteSession } from '../src/session';
import { params, seedFile, signal } from './support';

// `tables()` (WP 5.12, DIFF-4): every table and view of the database in a fixed number of statements, each the same
// TableStructure `table(ref)` builds.

const SCHEMA = `
CREATE TABLE customers ( /* People who order */
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE /* login name */,
  name VARCHAR(100) COLLATE NOCASE DEFAULT 'anon',
  score DECIMAL(10,2) CHECK (score >= 0),
  label TEXT GENERATED ALWAYS AS (name || ' <' || email || '>') VIRTUAL
);
CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL CONSTRAINT orders_customer_fk REFERENCES customers (id) ON DELETE CASCADE,
  placed DATE,
  note TEXT,
  CONSTRAINT one_note UNIQUE (customer_id, note)
);
CREATE INDEX orders_customer_placed ON orders (customer_id, placed DESC);
CREATE UNIQUE INDEX orders_note ON orders (lower(note)) WHERE note IS NOT NULL;
CREATE TRIGGER orders_touch AFTER INSERT ON orders BEGIN
  UPDATE customers SET score = score + 1 WHERE id = NEW.customer_id;
END;
CREATE VIEW big_orders AS SELECT id, note FROM orders WHERE id > 100;
CREATE TABLE notes (id INTEGER PRIMARY KEY, order_id INTEGER REFERENCES Orders);
CREATE TABLE ghost (x INTEGER REFERENCES missing);
CREATE TABLE pairs (a TEXT, b TEXT, PRIMARY KEY (b, a)) WITHOUT ROWID;
`;

/** `count` more tables, each with an index and a foreign key to customers. */
const extraTables = (count: number): string =>
  Array.from(
    { length: count },
    (_, i) =>
      `CREATE TABLE extra_${i} (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers (id));
CREATE INDEX extra_${i}_customer ON extra_${i} (customer_id);`,
  ).join('\n');

const label = (ref: ObjectRef) => `${ref.kind}:${ref.name}`;

const scope = { database: null, schema: null };

/** A view whose table was dropped: reading its columns fails with `no such table`. */
const BROKEN_VIEW = `
CREATE TABLE gone (a INTEGER);
CREATE VIEW broken AS SELECT a FROM gone;
DROP TABLE gone;
`;

let small: SqliteSession;
let large: SqliteSession;
let broken: SqliteSession;
beforeAll(async () => {
  small = await connectSqlite(params({ file: seedFile(SCHEMA, 'tables.db', 'file') }), signal());
  large = await connectSqlite(
    params({ file: seedFile(SCHEMA + extraTables(500), 'tables-large.db', 'file') }),
    signal(),
  );
  broken = await connectSqlite(
    params({ file: seedFile(SCHEMA + BROKEN_VIEW, 'tables-broken.db', 'file') }),
    signal(),
  );
});
afterAll(async () => {
  await small.close();
  await large.close();
  await broken.close();
});

describe('SqliteIntrospector.tables', () => {
  it('returns the tables and views objects() lists, each as table(ref) does', async () => {
    const { introspector } = small;
    const structures = await introspector.tables!(scope);
    const listed = await introspector.objects(scope, ['table', 'view']);
    expect(structures.map((s) => label(s.ref)).sort()).toEqual(listed.map((n) => label(n.ref)).sort());
    for (const structure of structures)
      expect(structure, label(structure.ref)).toEqual(await introspector.table(structure.ref));
  });

  it('reads the parts the pragmas and the stored SQL give', async () => {
    const byName = new Map((await small.introspector.tables!(scope)).map((s) => [s.ref.name, s]));
    const customers = byName.get('customers');
    expect(customers?.referencedBy).toEqual([
      { schema: null, table: 'orders', name: 'orders_customer_fk', columns: ['customer_id'] },
    ]);
    expect(customers?.uniques.map((u) => u.columns)).toEqual([['email']]);
    expect(customers?.info['Autoincrement']).toBe('yes');
    const orders = byName.get('orders');
    expect(orders?.referencedBy.map((r) => r.table)).toEqual(['notes']);
    expect(orders?.indexes.map((i) => i.name)).toEqual(['orders_customer_placed', 'orders_note']);
    expect(orders?.triggers.map((t) => t.name)).toEqual(['orders_touch']);
    expect(byName.get('notes')?.foreignKeys[0]?.referencedColumns).toEqual(['id']);
    expect(byName.get('ghost')?.foreignKeys[0]?.referencedColumns).toEqual([]);
    expect(byName.get('pairs')?.info['Without rowid']).toBe('yes');
    expect(byName.get('big_orders')?.definition).toBe('SELECT id, note FROM orders WHERE id > 100');
  });

  it('skips a view whose table is gone, and reads every other table and view', async () => {
    const { introspector } = broken;
    await expect(
      introspector.table({ ...scope, connectionId: '', name: 'broken', kind: 'view' }),
    ).rejects.toThrow(/no such table/);
    const structures = await introspector.tables!(scope);
    const listed = await introspector.objects(scope, ['table', 'view']);
    expect(structures.map((s) => label(s.ref)).sort()).toEqual(
      listed
        .map((n) => label(n.ref))
        .filter((l) => l !== 'view:broken')
        .sort(),
    );
    for (const structure of structures)
      expect(structure, label(structure.ref)).toEqual(await introspector.table(structure.ref));
  });

  it('sends as many statements with 500 more tables (DIFF-4)', async () => {
    const count = async (session: SqliteSession) => {
      let statements = 0;
      const structures = await session.introspector.tables!(scope, { onStatement: () => statements++ });
      return { statements, tables: structures.length };
    };
    const before = await count(small);
    const after = await count(large);
    expect(after.tables).toBe(before.tables + 500);
    expect(after.statements).toBe(before.statements);
    expect(before.statements).toBeLessThanOrEqual(10);
  });
});
