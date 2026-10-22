import { copyFileSync, statSync } from 'node:fs';

import type { ObjectKind, ObjectRef, TableStructure } from '@suite/contracts';
import type { IntrospectionStatement } from '@suite/driver-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SqliteIntrospector } from '../src/introspector';
import { connectSqlite, type SqliteSession } from '../src/session';
import { params, seedFile, signal, tempFile } from './support';

// Introspection from sqlite_schema and pragmas (WP 1.3 item 7).

const SCHEMA = `
CREATE TABLE customers ( /* People who order */
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE /* login name */,
  name VARCHAR(100) COLLATE NOCASE DEFAULT 'anon',
  score DECIMAL(10,2) CHECK (score >= 0),
  label TEXT GENERATED ALWAYS AS (name || ' <' || email || '>') VIRTUAL
);
CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL CONSTRAINT orders_customer_fk REFERENCES customers (id) ON DELETE CASCADE,
  placed DATE,
  total REAL,
  note TEXT,
  CONSTRAINT positive CHECK (total > 0)
);
CREATE INDEX orders_customer_placed ON orders (customer_id, placed DESC);
CREATE UNIQUE INDEX orders_note ON orders (lower(note)) WHERE note IS NOT NULL;
CREATE TRIGGER orders_touch AFTER INSERT ON orders BEGIN
  UPDATE customers SET score = score + 1 WHERE id = NEW.customer_id;
END;
CREATE VIEW big_orders AS SELECT id, total FROM orders WHERE total > 100;
CREATE TABLE nokey (a, b);
CREATE TABLE "Weird ""Name"" Tbl" (x TEXT);
CREATE TABLE pairs (a TEXT, b TEXT, PRIMARY KEY (b, a)) WITHOUT ROWID;
INSERT INTO customers (email, name, score) VALUES ('a@x', 'Ann', 1), ('b@x', 'Bob', 2);
`;

let file: string;
let session: SqliteSession;
beforeAll(async () => {
  file = seedFile(SCHEMA, 'introspect.db', 'file');
  session = await connectSqlite(params({ file }), signal());
});
afterAll(() => session.close());

const ref = (name: string, kind: ObjectKind = 'table'): ObjectRef => ({
  connectionId: '',
  database: null,
  schema: null,
  name,
  kind,
});

describe('objects', () => {
  it('lists tables, views, triggers and indexes from sqlite_schema, without sqlite_ internals', async () => {
    const nodes = await session.introspector.objects({ database: null, schema: null });
    const names = nodes.map((n) => `${n.ref.kind}:${n.ref.name}`);
    expect(names).toEqual(
      expect.arrayContaining([
        'table:customers',
        'table:orders',
        'table:nokey',
        'table:Weird "Name" Tbl',
        'view:big_orders',
        'trigger:orders_touch',
        'index:orders_customer_placed',
        'index:orders_note',
      ]),
    );
    expect(names.some((n) => n.includes('sqlite_'))).toBe(false);
    expect(nodes[0]?.ref).toMatchObject({ connectionId: '', database: null, schema: null });
  });

  it('filters by kind', async () => {
    const views = await session.introspector.objects({ database: null, schema: null }, ['view']);
    expect(views.map((n) => n.ref.name)).toEqual(['big_orders']);
  });

  it('has one database and no schemas or user types', async () => {
    expect(await session.introspector.databases()).toEqual(['main']);
    expect(await session.introspector.schemas(null)).toEqual([]);
    expect(await session.introspector.types(null)).toEqual([]);
  });
});

describe('table', () => {
  let customers: TableStructure;
  let orders: TableStructure;
  beforeAll(async () => {
    customers = await session.introspector.table(ref('customers'));
    orders = await session.introspector.table(ref('orders'));
  });

  it('reads columns from table_xinfo, with types, defaults, keys and generated columns', () => {
    expect(customers.columns.map((c) => c.name)).toEqual(['id', 'email', 'name', 'score', 'label']);
    expect(customers.columns[0]).toMatchObject({
      ordinal: 1,
      dataType: 'INTEGER',
      baseType: 'integer',
      nullable: false,
      autoIncrement: true,
      isPrimaryKey: true,
      generated: null,
    });
    expect(customers.columns[1]).toMatchObject({
      nullable: false,
      comment: 'login name',
      isPrimaryKey: false,
    });
    expect(customers.columns[2]).toMatchObject({
      dataType: 'VARCHAR(100)',
      baseType: 'varchar',
      length: 100,
      default: "'anon'",
      collation: 'NOCASE',
      nullable: true,
    });
    expect(customers.columns[3]).toMatchObject({ baseType: 'decimal', precision: 10, scale: 2 });
    expect(customers.columns[4]).toMatchObject({
      generated: { expression: "name || ' <' || email || '>'", stored: false },
    });
    expect(customers.primaryKey).toEqual(['id']);
  });

  it('reads the table comment, unique constraint and checks', () => {
    expect(customers.comment).toBe('People who order');
    expect(customers.uniques).toEqual([{ name: 'sqlite_autoindex_customers_1', columns: ['email'] }]);
    expect(customers.checks).toEqual([{ name: 'customers_check_1', expression: 'score >= 0' }]);
    expect(orders.checks).toEqual([{ name: 'positive', expression: 'total > 0' }]);
  });

  it('reads indexes with their columns, order, expressions and predicates', () => {
    const byName = new Map(orders.indexes.map((i) => [i.name, i]));
    expect(byName.get('orders_customer_placed')).toEqual({
      name: 'orders_customer_placed',
      columns: [
        { name: 'customer_id', expression: null, order: 'asc' },
        { name: 'placed', expression: null, order: 'desc' },
      ],
      unique: false,
      primary: false,
      method: null,
      where: null,
    });
    expect(byName.get('orders_note')).toMatchObject({
      unique: true,
      columns: [{ name: null, expression: 'lower(note)', order: 'asc' }],
      where: 'note IS NOT NULL',
    });
  });

  it('reads foreign keys with their names and actions, and what references a table', () => {
    expect(orders.foreignKeys).toEqual([
      {
        name: 'orders_customer_fk',
        columns: ['customer_id'],
        referencedSchema: null,
        referencedTable: 'customers',
        referencedColumns: ['id'],
        onUpdate: 'noAction',
        onDelete: 'cascade',
      },
    ]);
    expect(orders.columns[1]?.foreignKey).toEqual({ schema: null, table: 'customers', column: 'id' });
    expect(customers.referencedBy).toEqual([
      { schema: null, table: 'orders', name: 'orders_customer_fk', columns: ['customer_id'] },
    ]);
  });

  it('reads triggers', () => {
    expect(orders.triggers).toEqual([
      {
        name: 'orders_touch',
        timing: 'AFTER',
        events: ['INSERT'],
        definition: expect.stringContaining('CREATE TRIGGER orders_touch') as string,
        enabled: true,
      },
    ]);
  });

  it('reports database facts in info', () => {
    expect(customers.info).toMatchObject({
      'Page size': expect.stringMatching(/^\d+$/) as string,
      'Page count': expect.stringMatching(/^\d+$/) as string,
      'File size': String(statSync(file).size),
      'Journal mode': 'delete',
      'SQLite version': session.server.version,
      'Without rowid': 'no',
    });
  });

  it('reads a WITHOUT ROWID table with a composite key in key order', async () => {
    const pairs = await session.introspector.table(ref('pairs'));
    expect(pairs.primaryKey).toEqual(['b', 'a']);
    expect(pairs.info['Without rowid']).toBe('yes');
    expect(pairs.indexes).toEqual([]);
    expect(pairs.columns.every((c) => !c.autoIncrement)).toBe(true);
  });

  it('reports no key for a table without one', async () => {
    const nokey = await session.introspector.table(ref('nokey'));
    expect(nokey.primaryKey).toBeNull();
    expect(nokey.uniques).toEqual([]);
    expect(nokey.columns.map((c) => [c.name, c.dataType])).toEqual([
      ['a', ''],
      ['b', ''],
    ]);
  });

  it('reads a view with its columns and definition', async () => {
    const view = await session.introspector.table(ref('big_orders', 'view'));
    expect(view.columns.map((c) => c.name)).toEqual(['id', 'total']);
    expect(view.definition).toBe('SELECT id, total FROM orders WHERE total > 100');
    expect(view.primaryKey).toBeNull();
  });

  it('handles names that need quoting', async () => {
    const weird = await session.introspector.table(ref('Weird "Name" Tbl'));
    expect(weird.columns.map((c) => c.name)).toEqual(['x']);
  });

  it('rejects an unknown table with NOT_FOUND', async () => {
    await expect(session.introspector.table(ref('nope'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('ddl', () => {
  it('returns a table with its indexes and triggers, each statement ended', async () => {
    const ddl = await session.introspector.ddl(ref('orders'));
    expect(ddl.startsWith('CREATE TABLE orders (')).toBe(true);
    expect(ddl).toContain('CREATE INDEX orders_customer_placed ON orders (customer_id, placed DESC);');
    expect(ddl).toContain('CREATE UNIQUE INDEX orders_note');
    expect(ddl).toContain('CREATE TRIGGER orders_touch');
    expect(ddl.trimEnd().endsWith('END;')).toBe(true);
  });

  it('returns the stored SQL of a view, index or trigger', async () => {
    expect(await session.introspector.ddl(ref('big_orders', 'view'))).toBe(
      'CREATE VIEW big_orders AS SELECT id, total FROM orders WHERE total > 100;\n',
    );
    expect(await session.introspector.ddl(ref('orders_note', 'index'))).toContain('WHERE note IS NOT NULL;');
  });

  it('rejects an unknown object with NOT_FOUND', async () => {
    await expect(session.introspector.ddl(ref('nope'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('completion and counts', () => {
  it('lists tables and views with their columns', async () => {
    const completion = await session.introspector.completion({ database: null, schema: null });
    expect(completion.defaultSchema).toBeNull();
    expect(completion.truncated).toBe(false);
    expect(completion.tables.find((t) => t.name === 'customers')).toEqual({
      schema: null,
      name: 'customers',
      kind: 'table',
      columns: [
        { name: 'id', dataType: 'INTEGER' },
        { name: 'email', dataType: 'TEXT' },
        { name: 'name', dataType: 'VARCHAR(100)' },
        { name: 'score', dataType: 'DECIMAL(10,2)' },
        { name: 'label', dataType: 'TEXT' },
      ],
    });
    expect(completion.tables.find((t) => t.name === 'big_orders')?.kind).toBe('view');
  });

  it('lists the built-in scalar, aggregate and window functions once each, for autocomplete (SQL-2)', async () => {
    const { functions } = await session.introspector.completion({ database: null, schema: null });
    const names = functions.map((f) => f.name);
    for (const name of ['coalesce', 'substr', 'count', 'group_concat', 'row_number', 'json_extract'])
      expect(names, name).toContain(name);
    expect(new Set(names).size).toBe(names.length);
    expect(functions.every((f) => f.schema === null && f.signature === null)).toBe(true);
    expect(names.some((n) => n.startsWith('sqlite_rename'))).toBe(false);
  });

  it('falls back to a static list of functions when pragma_function_list is unavailable', async () => {
    const run = (sql: string): Promise<Record<string, unknown>[]> =>
      sql.includes('pragma_function_list') ? Promise.reject(new Error('no such table')) : Promise.resolve([]);
    const introspector = new SqliteIntrospector(run, ':memory:', '3.45.0');
    const names = (await introspector.completion()).functions.map((f) => f.name);
    expect(names).toEqual(expect.arrayContaining(['coalesce', 'count', 'row_number', 'json_extract']));
  });

  it('reports its catalog statements, none failing, before ANALYZE has made sqlite_stat1 (SQL-12)', async () => {
    const statements: IntrospectionStatement[] = [];
    await session.introspector.estimateCount(ref('customers'), { onStatement: (s) => statements.push(s) });
    expect(statements.length).toBeGreaterThan(0);
    expect(statements.filter((s) => s.status !== 'ok')).toEqual([]);
  });

  it('estimates row counts, from sqlite_stat1 after ANALYZE', async () => {
    expect(await session.introspector.estimateCount(ref('customers'))).toBe(2);
    expect(await session.introspector.estimateCount(ref('nope'))).toBeNull();
    await session.run('ANALYZE');
    expect(await session.introspector.estimateCount(ref('customers'))).toBe(2);
  });
});

// A file libSQL wrote (test/fixtures/libsql/vector.db): a `docs` table with an F32_BLOB(3) column and a libSQL vector
// index, whose shadow tables SQLite sees as ordinary ones (WP 5.7 plan §2.2, §2.8).
describe("libSQL's own tables", () => {
  const VECTOR_DB = new URL('../../../test/fixtures/libsql/vector.db', import.meta.url);
  let libsql: SqliteSession;
  beforeAll(async () => {
    const copy = tempFile('vector.db', 'file');
    copyFileSync(VECTOR_DB, copy);
    libsql = await connectSqlite(params({ file: copy }), signal());
  });
  afterAll(() => libsql.close());

  const run = (sql: string) =>
    libsql.execute(sql, {
      signal: signal(),
      batchSize: 100,
      onColumns: () => {},
      onRows: () => Promise.resolve(),
    });

  it('lists the table and its vector index, not the index’s shadow table or libSQL’s metadata', async () => {
    const names = (await libsql.introspector.objects({ database: null, schema: null })).map(
      (n) => `${n.ref.kind}:${n.ref.name}`,
    );
    expect(names).toEqual(['table:docs', 'index:docs_emb']);
    const completion = await libsql.introspector.completion({ database: null, schema: null });
    expect(completion.tables.map((t) => t.name)).toEqual(['docs']);
  });

  it('keeps a table that is only named like a shadow table', async () => {
    const plain = await connectSqlite(
      params({
        file: seedFile(
          'CREATE TABLE orders (id INTEGER PRIMARY KEY); CREATE TABLE orders_shadow (id INTEGER);' +
            'CREATE INDEX orders_shadow_idx ON orders_shadow (id)',
        ),
      }),
      signal(),
    );
    try {
      const names = (await plain.introspector.objects({ database: null, schema: null })).map(
        (n) => n.ref.name,
      );
      expect(names).toEqual(['orders', 'orders_shadow', 'orders_shadow_idx']);
    } finally {
      await plain.close();
    }
  });

  it('reads the vector table, and explains why a write to it fails', async () => {
    await expect(run('SELECT id, title, emb FROM docs')).resolves.toMatchObject({ returnedRows: true });
    const error = await run("INSERT INTO docs (title) VALUES ('third')").catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'QUERY_ERROR', message: 'unknown function: libsql_vector_idx()' });
    expect((error as { hint?: string }).hint).toMatch(/libSQL vector indexes or functions/);
  });
});
