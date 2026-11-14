import type { ObjectRef } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { REDSHIFT_CATALOG_SQL } from '#driver-postgres/profiles/redshift/introspect/sql';
import { RedshiftIntrospector } from '#driver-postgres/profiles/redshift/introspector';
import { fakeCatalog, fixtureNames } from './fake-catalog';

// Redshift's introspection (WP 5.6 plan §2.3, Task 5.2) over catalog fixtures written from the AWS docs until PR 7
// records them from a cluster: a dist-key table with a compound sort key, an EVEN table, an interleaved one, a view, a
// materialized view (and its internal table), a function and a procedure.

const ref = (name: string, kind: ObjectRef['kind'] = 'table', signature?: string): ObjectRef => ({
  connectionId: '',
  database: 'dev',
  schema: 'public',
  name,
  kind,
  ...(signature === undefined ? {} : { signature }),
});

const introspector = () => {
  const { catalog, asked } = fakeCatalog();
  return { introspector: new RedshiftIntrospector(catalog), asked };
};

describe('REDSHIFT_CATALOG_SQL', () => {
  it('reads pg_catalog or SVV views, never both in one query: a leader-node function can’t join a compute table', () => {
    for (const [name, sql] of Object.entries(REDSHIFT_CATALOG_SQL)) {
      const pg = /\bpg_/i.test(sql);
      const svv = /\bsvv_/i.test(sql);
      expect(pg && svv, name).toBe(false);
      expect(pg || svv || name === 'SCOPE', name).toBe(true);
    }
  });

  it('uses nothing Redshift lacks: no json_agg, unnest, arrays or ANY(…)', () => {
    for (const [name, sql] of Object.entries(REDSHIFT_CATALOG_SQL))
      for (const missing of ['json_agg', 'json_build_object', 'unnest', 'ANY(', '::oid[]', 'ARRAY'])
        expect(sql.toLowerCase(), `${name} names ${missing}`).not.toContain(missing.toLowerCase());
  });

  it('has a fixture for every query', () => {
    expect(fixtureNames().sort()).toEqual([...Object.keys(REDSHIFT_CATALOG_SQL), 'SHOW'].sort());
  });
});

describe('RedshiftIntrospector', () => {
  it('lists databases and schemas, with the system ones marked', async () => {
    const { introspector: i } = introspector();
    expect(await i.databases()).toEqual(['dev', 'sales']);
    expect(await i.schemas(null)).toEqual([
      { name: 'information_schema', isSystem: true },
      { name: 'pg_catalog', isSystem: true },
      { name: 'pg_internal', isSystem: true },
      { name: 'public', isSystem: false },
      { name: 'suite_scratch', isSystem: false },
    ]);
  });

  it('lists a schema’s objects with their kinds, materialized views marked and their internal tables left out', async () => {
    const { introspector: i } = introspector();
    const nodes = await i.objects({ database: 'dev', schema: 'public' });
    expect(nodes.map((node) => [node.ref.name, node.ref.kind])).toEqual([
      ['clicks', 'table'],
      ['customers', 'table'],
      ['events', 'table'],
      ['order_totals', 'materializedView'],
      ['orders', 'table'],
      ['recent_orders', 'view'],
      ['f_add', 'function'],
      ['refresh_totals', 'procedure'],
    ]);
    expect(nodes.find((node) => node.ref.name === 'f_add')?.ref.signature).toBe('integer, integer');
    expect(await i.objects({ database: 'dev', schema: 'public' }, ['view'])).toHaveLength(1);
  });

  it('lists every user schema’s objects without a schema', async () => {
    const { introspector: i } = introspector();
    const nodes = await i.objects({ database: 'dev', schema: null }, ['table']);
    expect(nodes.map((node) => node.ref.name)).toEqual(['clicks', 'customers', 'events', 'orders']);
  });

  it('reads a dist-key table with a compound sort key: columns, the informational keys and its Info keys', async () => {
    const { introspector: i } = introspector();
    const table = await i.table(ref('orders'));
    expect(table.columns.map((c) => [c.name, c.dataType, c.nullable, c.autoIncrement, c.default])).toEqual([
      ['id', 'bigint', false, true, null],
      ['customer_id', 'integer', false, false, null],
      ['created_at', 'timestamp without time zone', true, false, null],
      ['total', 'numeric(12,2)', true, false, '0'],
      ['status', 'character varying(20)', true, false, "'new'::character varying"],
    ]);
    expect(table.columns.find((c) => c.name === 'total')).toMatchObject({
      precision: 12,
      scale: 2,
      comment: 'Order total',
    });
    expect(table.columns.find((c) => c.name === 'status')?.length).toBe(20);
    expect(table.primaryKey).toEqual(['id']);
    expect(table.uniques).toEqual([{ name: 'orders_status_key', columns: ['status', 'id'] }]);
    expect(table.foreignKeys).toEqual([
      {
        name: 'orders_customer_id_fkey',
        columns: ['customer_id'],
        referencedSchema: 'public',
        referencedTable: 'customers',
        referencedColumns: ['id'],
        onUpdate: 'noAction',
        onDelete: 'noAction',
      },
    ]);
    expect(table.columns.find((c) => c.name === 'customer_id')?.foreignKey).toEqual({
      schema: 'public',
      table: 'customers',
      column: 'id',
    });
    expect(table.info).toMatchObject({
      distStyle: 'KEY',
      distKey: 'customer_id',
      sortKey: 'COMPOUND (created_at, id)',
      constraints: 'Not enforced',
      owner: 'suite',
      rowEstimate: '120000',
    });
    expect(table.comment).toBe('Orders placed');
    expect(table).toMatchObject({ indexes: [], triggers: [], checks: [], referencedBy: [] });
    expect(table.ref).toMatchObject({ schema: 'public', name: 'orders', kind: 'table' });
  });

  it('reads an EVEN table, an ALL table and an interleaved sort key', async () => {
    const { introspector: i } = introspector();
    expect((await i.table(ref('events'))).info).toMatchObject({ distStyle: 'EVEN' });
    expect((await i.table(ref('events'))).info).not.toHaveProperty('sortKey');
    expect((await i.table(ref('customers'))).info).toMatchObject({ distStyle: 'ALL' });
    expect((await i.table(ref('clicks'))).info).toMatchObject({ sortKey: 'INTERLEAVED (a, b)' });
  });

  it('reads views and materialized views by kind', async () => {
    const { introspector: i } = introspector();
    expect((await i.table(ref('recent_orders', 'view'))).ref.kind).toBe('view');
    expect((await i.table(ref('order_totals', 'materializedView'))).ref.kind).toBe('materializedView');
  });

  it('says a table that isn’t there doesn’t exist', async () => {
    const { introspector: i } = introspector();
    await expect(i.table(ref('missing'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('gives DDL from SHOW TABLE, SHOW VIEW and SHOW PROCEDURE, with names quoted', async () => {
    const { introspector: i, asked } = introspector();
    expect(await i.ddl(ref('orders'))).toMatch(/^CREATE TABLE public\.orders/);
    expect(await i.ddl(ref('recent_orders', 'view'))).toMatch(/^SELECT orders\.id/);
    expect(await i.ddl(ref('refresh_totals', 'procedure', ''))).toMatch(/^CREATE OR REPLACE PROCEDURE/);
    expect(asked.map((query) => query.sql).filter((sql) => sql.startsWith('SHOW'))).toEqual([
      'SHOW TABLE "public"."orders"',
      'SHOW VIEW "public"."recent_orders"',
      'SHOW PROCEDURE "public"."refresh_totals"()',
    ]);
    expect(await i.ddl(ref('public', 'schema'))).toBe('CREATE SCHEMA "public";');
    await expect(i.ddl(ref('f_add', 'function', 'integer, integer'))).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
    await expect(i.ddl(ref('refresh_totals', 'procedure', "x'); DROP TABLE t; --"))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('estimates a count from reltuples, and has no types to list', async () => {
    const { introspector: i } = introspector();
    expect(await i.estimateCount(ref('orders'))).toBe(120_000);
    expect(await i.types('dev')).toEqual([]);
  });

  it('gives completion the default schema’s columns and every table’s name', async () => {
    const { introspector: i } = introspector();
    const completion = await i.completion({ database: 'dev', schema: null });
    expect(completion.defaultSchema).toBe('public');
    expect(completion.tables.find((t) => t.name === 'orders')?.columns).toEqual([
      { name: 'id', dataType: 'bigint' },
      { name: 'customer_id', dataType: 'integer' },
    ]);
    expect(completion.tables.find((t) => t.name === 'events')?.columns).toEqual([]);
    expect(completion.functions).toEqual([
      { schema: 'public', name: 'f_add', signature: 'integer, integer' },
      { schema: 'public', name: 'refresh_totals', signature: '' },
    ]);
    expect(completion.truncated).toBe(false);
  });
});
