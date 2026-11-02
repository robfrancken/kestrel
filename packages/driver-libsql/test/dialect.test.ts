import type { ObjectRef, TableChange } from '@suite/contracts';
import type { DriverSession } from '@suite/driver-api';
import { createSqliteDialect } from '@suite/driver-sqlite/family';
import { afterEach, describe, expect, it } from 'vitest';

import { libsqlDescriptor } from '../src';
import { createLibsqlDialect } from '../src/dialect';
import { createFakeSqld, type FakeSqld } from './support/fake-sqld';
import { params, signal, TOKEN } from './support/params';

// The SQLite dialect, introspection and plans, reused (plan §2.8–§2.10).

const dialect = createLibsqlDialect();
const sqlite = createSqliteDialect();
const ref = (name: string): ObjectRef => ({
  connectionId: '',
  database: null,
  schema: null,
  name,
  kind: 'table',
});

let fake: FakeSqld | null = null;
let session: DriverSession | null = null;
afterEach(async () => {
  await session?.close();
  fake?.close();
  session = null;
  fake = null;
});

const run = (s: DriverSession, sql: string) =>
  s.execute(sql, {
    signal: signal(),
    batchSize: 100,
    onColumns: () => undefined,
    onRows: () => Promise.resolve(),
  });

async function seeded(): Promise<DriverSession> {
  fake = createFakeSqld({ token: TOKEN });
  session = await libsqlDescriptor.connect(params(fake), signal());
  for (const sql of [
    'CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL)',
    'CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers (id), total REAL)',
    'CREATE INDEX orders_customer ON orders (customer_id)',
    'CREATE VIEW big_orders AS SELECT * FROM orders WHERE total > 100',
  ])
    await run(session, sql);
  return session;
}

describe('the libSQL dialect', () => {
  it('is SQLite’s, under its own engine id', () => {
    expect(dialect).toMatchObject({
      engine: 'libsql',
      sqlToolsDialect: 'sqlite',
      parameterStyle: 'questionMark',
    });
    const select = { ref: ref('orders'), columns: null, filters: null, sort: [], limit: 10, offset: 0 };
    expect(dialect.select(select)).toBe(sqlite.select(select));
    expect(dialect.literal("O'Brien")).toBe(sqlite.literal("O'Brien"));
    expect(dialect.explain('SELECT 1')).toBe('EXPLAIN QUERY PLAN SELECT 1');
  });

  it('lists libSQL’s vector types in the type picker', () => {
    const names = dialect.typeCatalog().map((t) => t.name);
    for (const vector of ['F32_BLOB', 'F64_BLOB', 'F16_BLOB', 'FB16_BLOB', 'F8_BLOB', 'F1BIT_BLOB'])
      expect(names).toContain(vector);
    expect(dialect.typeCatalog().find((t) => t.name === 'F32_BLOB')).toMatchObject({
      category: 'binary',
      params: 'length',
      aliases: ['FLOAT32'],
    });
  });

  it('rebuilds a table without legacy_alter_table, which libSQL servers refuse', async () => {
    const s = await seeded();
    const current = await s.introspector.table(ref('orders'));
    const change: TableChange = {
      kind: 'alterColumn',
      name: 'total',
      column: {
        name: 'total',
        dataType: 'NUMERIC',
        nullable: true,
        default: { kind: 'none' },
        autoIncrement: false,
        comment: null,
        collation: null,
      },
    };
    const { statements } = await dialect.structure(
      { kind: 'alterTable', ref: ref('orders'), changes: [change] },
      current,
    );
    expect(statements.join('\n')).not.toMatch(/legacy_alter_table/);
    // A view names the table, so the server's rename check stops it: drop the view, then it applies.
    await run(s, 'DROP VIEW big_orders');
    for (const sql of statements) await run(s, sql);
    expect(
      (await s.introspector.table(ref('orders'))).columns.find((c) => c.name === 'total')?.dataType,
    ).toBe('NUMERIC');
  });
});

describe('introspection over Hrana', () => {
  it('lists, describes and writes DDL for objects, reporting each catalog query', async () => {
    const s = await seeded();
    const statements: string[] = [];
    const onStatement = (entry: { sql: string }) => void statements.push(entry.sql);
    const objects = await s.introspector.objects({ database: null, schema: null }, undefined, {
      onStatement,
    });
    expect(objects.map((o) => [o.ref.name, o.ref.kind]).sort()).toEqual([
      ['big_orders', 'view'],
      ['customers', 'table'],
      ['orders', 'table'],
      ['orders_customer', 'index'],
    ]);
    expect(statements.length).toBeGreaterThan(0);
    const orders = await s.introspector.table(ref('orders'));
    expect(orders.foreignKeys[0]).toMatchObject({ columns: ['customer_id'], referencedTable: 'customers' });
    expect(orders.indexes.map((i) => i.name)).toEqual(['orders_customer']);
    expect(orders.info).not.toHaveProperty('File size');
    expect(await s.introspector.ddl(ref('customers'))).toMatch(/^CREATE TABLE customers/);
    expect(
      (await s.introspector.completion({ database: null, schema: null })).tables.map((t) => t.name).sort(),
    ).toEqual(['big_orders', 'customers', 'orders']);
  });
});

describe('plans', () => {
  it('are SQLite’s EXPLAIN QUERY PLAN, normalized', async () => {
    const s = await seeded();
    const plan = await libsqlDescriptor.explainPlan?.(s, 'SELECT * FROM orders WHERE customer_id = 1', {
      analyze: false,
      signal: signal(),
    });
    expect(plan).toMatchObject({ engine: 'libsql', analyzed: false });
    expect(JSON.stringify(plan?.root)).toMatch(/orders_customer/);
  });
});
