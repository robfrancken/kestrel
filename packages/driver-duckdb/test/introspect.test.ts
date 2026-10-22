import type { IntrospectionStatement } from '@suite/driver-api';
import type { ObjectKind, ObjectRef } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectDuckdb, type DuckdbSession } from '../src/session';
import { SETUP_SQL } from './setup-sql';
import { params, run } from './support';

// WP 5.4 plan §2.8: introspection from DuckDB's metadata functions, every catalog query reported (SQL-12).

let session: DuckdbSession;
beforeAll(async () => {
  session = await connectDuckdb(params(), new AbortController().signal);
  for (const sql of SETUP_SQL) await run(session, sql);
});
afterAll(() => session.close());

const ref = (name: string, kind: ObjectKind = 'table', schema = 'main'): ObjectRef => ({
  connectionId: '',
  database: 'memory',
  schema,
  name,
  kind,
});

describe('the introspector', () => {
  it('lists the one database, and its schemas', async () => {
    expect(await session.introspector.databases()).toEqual(['memory']);
    expect(await session.introspector.schemas('memory')).toEqual([
      { name: 'main', isSystem: false },
      { name: 'suite_other', isSystem: false },
    ]);
  });

  it('lists each kind of object', async () => {
    const names = async (kinds: ObjectKind[], schema = 'main') =>
      (await session.introspector.objects({ database: 'memory', schema }, kinds)).map((n) => n.ref.name);
    expect(await names(['table'])).toEqual([
      'Weird "Name" Tbl',
      'suite_big',
      'suite_customers',
      'suite_nokey',
      'suite_orders',
      'suite_types',
    ]);
    expect(await names(['view'])).toEqual(['suite_view']);
    expect(await names(['index'])).toEqual(['suite_orders_customer_placed']);
    expect(await names(['sequence'])).toEqual(['suite_seq']);
    expect(await names(['type'])).toEqual(['suite_mood']);
    expect(await names(['table'], 'suite_other')).toEqual(['suite_customers']);
    const customers = (
      await session.introspector.objects({ database: 'memory', schema: 'main' }, ['table'])
    ).find((n) => n.ref.name === 'suite_customers');
    expect(customers?.comment).toBe('Customers of the conformance suite');
  });

  it("describes a table's columns, keys, indexes, checks and comments", async () => {
    const orders = await session.introspector.table(ref('suite_orders'));
    expect(orders.columns.map((c) => [c.name, c.dataType, c.nullable, c.isPrimaryKey])).toEqual([
      ['id', 'INTEGER', false, true],
      ['customer_id', 'INTEGER', false, false],
      ['placed', 'DATE', false, false],
      ['total', 'DECIMAL(10,2)', false, false],
      ['note', 'VARCHAR', true, false],
    ]);
    expect(orders.columns[0]?.default).toBe("nextval('suite_seq')");
    expect(orders.columns[3]).toMatchObject({ precision: 10, scale: 2, default: '0' });
    expect(orders.primaryKey).toEqual(['id']);
    expect(orders.foreignKeys).toEqual([
      expect.objectContaining({
        columns: ['customer_id'],
        referencedSchema: 'main',
        referencedTable: 'suite_customers',
        referencedColumns: ['id'],
        onDelete: 'noAction',
        onUpdate: 'noAction',
      }),
    ]);
    expect(orders.columns[1]?.foreignKey).toEqual({ schema: 'main', table: 'suite_customers', column: 'id' });
    expect(orders.indexes).toEqual([
      expect.objectContaining({
        name: 'suite_orders_customer_placed',
        unique: false,
        primary: false,
        columns: [
          { name: 'customer_id', expression: null, order: null },
          { name: 'placed', expression: null, order: null },
        ],
      }),
    ]);
    expect(orders.checks).toEqual([
      expect.objectContaining({ expression: expect.stringContaining('total >= 0') as string }),
    ]);
    const customers = await session.introspector.table(ref('suite_customers'));
    expect(customers.uniques).toEqual([expect.objectContaining({ columns: ['email'] })]);
    expect(customers.comment).toBe('Customers of the conformance suite');
    expect(customers.columns.find((c) => c.name === 'email')?.comment).toBe('Where receipts go');
    expect(customers.columns.find((c) => c.name === 'mood')?.enumValues).toEqual(['happy', 'sad']);
    expect(customers.referencedBy).toEqual([
      expect.objectContaining({ schema: 'main', table: 'suite_orders', columns: ['customer_id'] }),
    ]);
    const view = await session.introspector.table(ref('suite_view', 'view'));
    expect(view.columns.map((c) => c.name)).toEqual(['id', 'email', 'orders']);
    expect(view.definition).toContain('SELECT');
  });

  it('gives every table of a scope at once, each as table() gives it', async () => {
    const all = await session.introspector.tables?.({ database: 'memory', schema: 'main' });
    expect(all?.map((t) => t.ref.name).sort()).toEqual(
      [
        'Weird "Name" Tbl',
        'suite_big',
        'suite_customers',
        'suite_nokey',
        'suite_orders',
        'suite_types',
        'suite_view',
      ].sort(),
    );
    for (const structure of all ?? [])
      expect(structure).toEqual(await session.introspector.table(structure.ref));
  });

  it('writes DDL a table can be rebuilt from', async () => {
    const ddl = await session.introspector.ddl(ref('suite_orders'));
    expect(ddl).toContain('CREATE TABLE suite_orders');
    expect(ddl).toContain('CREATE INDEX suite_orders_customer_placed');
    // Its id's default calls nextval('suite_seq'): the sequence comes first, so the DDL runs in an empty database.
    expect(ddl.indexOf('CREATE SEQUENCE IF NOT EXISTS suite_seq')).toBeGreaterThanOrEqual(0);
    expect(ddl.indexOf('CREATE SEQUENCE IF NOT EXISTS suite_seq')).toBeLessThan(ddl.indexOf('CREATE TABLE'));
    expect(await session.introspector.ddl(ref('suite_customers'))).toContain(
      'COMMENT ON TABLE "main"."suite_customers" IS \'Customers of the conformance suite\';',
    );
    expect(await session.introspector.ddl(ref('suite_view', 'view'))).toContain('CREATE VIEW suite_view');
    expect(await session.introspector.ddl(ref('suite_seq', 'sequence'))).toContain(
      'CREATE SEQUENCE suite_seq',
    );
    expect(await session.introspector.ddl(ref('suite_mood', 'type'))).toBe(
      'CREATE TYPE "main"."suite_mood" AS ENUM (\'happy\', \'sad\');',
    );
  });

  it('estimates row counts, lists enum types and completes names', async () => {
    expect(await session.introspector.estimateCount(ref('suite_big'))).toBeGreaterThan(0);
    expect(await session.introspector.estimateCount(ref('suite_view', 'view'))).toBeNull();
    expect(await session.introspector.types('memory')).toEqual([
      expect.objectContaining({ name: 'suite_mood', category: 'enum', userDefined: true }),
    ]);
    const completion = await session.introspector.completion({ database: 'memory', schema: 'main' });
    expect(completion.defaultSchema).toBe('main');
    expect(completion.tables.find((t) => t.name === 'suite_orders')?.columns?.map((c) => c.name)).toEqual([
      'id',
      'customer_id',
      'placed',
      'total',
      'note',
    ]);
  });

  it('reports every catalog query, with its parameters bound', async () => {
    const statements: IntrospectionStatement[] = [];
    await session.introspector
      .table(ref("O'Brien"), { onStatement: (s) => statements.push(s) })
      .catch(() => null);
    expect(statements.length).toBeGreaterThan(0);
    for (const statement of statements) expect(statement.sql).not.toContain("O'Brien");
  });
});
