import type { ObjectRef, TableStructure } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PostgresIntrospector } from '../src/introspector';
import type { PostgresSession } from '../src/session';
import { run, scratchDatabase, SERVERS, type Server } from './support';

const SETUP = [
  'CREATE SCHEMA app',
  `CREATE TYPE app.mood AS ENUM ('sad', 'ok', 'happy')`,
  'CREATE DOMAIN app.positive AS integer NOT NULL DEFAULT 1 CHECK (VALUE > 0)',
  'CREATE TYPE app.pair AS (a integer, b text)',
  `CREATE TABLE app.customers (
     id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     email varchar(255) NOT NULL UNIQUE,
     name text COLLATE "C",
     mood app.mood DEFAULT 'ok',
     score numeric(10,2),
     tags text[],
     full_name text GENERATED ALWAYS AS (upper(name)) STORED,
     created timestamptz(3) DEFAULT now(),
     level app.positive)`,
  `COMMENT ON TABLE app.customers IS 'Customers'`,
  `COMMENT ON COLUMN app.customers.email IS 'Login'`,
  `CREATE TABLE app.orders (
     id bigserial PRIMARY KEY,
     customer_id integer NOT NULL REFERENCES app.customers(id) ON DELETE CASCADE ON UPDATE RESTRICT,
     status text,
     total numeric(10,2) CHECK (total >= 0),
     CONSTRAINT orders_status_total_key UNIQUE (status, total))`,
  'CREATE INDEX orders_status_idx ON app.orders (status DESC, lower(status)) WHERE status IS NOT NULL',
  'CREATE TRIGGER orders_trg BEFORE UPDATE ON app.orders FOR EACH ROW EXECUTE FUNCTION suppress_redundant_updates_trigger()',
  'ALTER TABLE app.orders DISABLE TRIGGER orders_trg',
  // The same trigger name on a second table: ddl() must pick the one the ref names.
  'CREATE TABLE app.notes (id integer)',
  'CREATE TRIGGER orders_trg BEFORE UPDATE ON app.notes FOR EACH ROW EXECUTE FUNCTION suppress_redundant_updates_trigger()',
  'CREATE VIEW app.big_orders AS SELECT id, total FROM app.orders WHERE total > 100',
  'CREATE MATERIALIZED VIEW app.order_totals AS SELECT customer_id, sum(total) AS total FROM app.orders GROUP BY customer_id',
  'CREATE TABLE app.events (id integer, at date NOT NULL) PARTITION BY RANGE (at)',
  `CREATE TABLE app.events_2026 PARTITION OF app.events FOR VALUES FROM ('2026-01-01') TO ('2027-01-01')`,
  'CREATE SEQUENCE app.counter AS integer INCREMENT BY 5 MINVALUE 1 MAXVALUE 1000 START 10 CACHE 2 CYCLE',
  `CREATE FUNCTION app.add(a integer, b integer) RETURNS integer LANGUAGE sql IMMUTABLE AS 'SELECT a + b'`,
  `CREATE FUNCTION app.add(a numeric, b numeric) RETURNS numeric LANGUAGE sql AS 'SELECT a + b'`,
  `CREATE PROCEDURE app.reset() LANGUAGE sql AS 'DELETE FROM app.orders'`,
  'CREATE FOREIGN DATA WRAPPER suite_fdw',
  'CREATE SERVER suite_srv FOREIGN DATA WRAPPER suite_fdw',
  'CREATE FOREIGN TABLE app.remote (a integer) SERVER suite_srv',
  'CREATE TABLE app.serials (id serial PRIMARY KEY, n integer)',
  'CREATE SCHEMA other',
  'CREATE TABLE other.elsewhere (x integer)',
  `INSERT INTO app.customers (email, name) VALUES ('a@x', 'Ada'), ('b@x', 'Bob'), ('c@x', 'Cy')`,
  'ANALYZE app.customers',
];

/** What a DDL copy must preserve (the Info tab and the ref may differ). */
const shape = (s: TableStructure) => ({
  columns: s.columns,
  primaryKey: s.primaryKey,
  indexes: s.indexes,
  foreignKeys: s.foreignKeys,
  checks: s.checks,
  uniques: s.uniques,
  triggers: s.triggers,
  comment: s.comment,
  definition: s.definition,
});

describe.each(SERVERS)('introspection on $label', (server: Server) => {
  let db: Awaited<ReturnType<typeof scratchDatabase>>;
  let session: PostgresSession;
  const at = (name: string, kind: ObjectRef['kind'] = 'table', schema = 'app'): ObjectRef => ({
    connectionId: '',
    database: db.name,
    schema,
    name,
    kind,
  });

  beforeAll(async () => {
    db = await scratchDatabase(server, 'pg-introspect');
    session = await db.connect({ options: { search_path: 'app, public' } });
    for (const sql of SETUP) await run(session, sql);
  });
  afterAll(async () => {
    await session.close();
    await db.drop();
  });

  it('lists connectable, non-template databases', async () => {
    const names = await session.introspector.databases();
    expect(names).toContain(db.name);
    expect(names).not.toContain('template0');
    expect(names).not.toContain('template1');
  });

  it('lists schemas, flags the system ones and hides toast and temp schemas', async () => {
    await run(session, 'CREATE TEMP TABLE scratch (a int)');
    const schemas = await session.introspector.schemas(db.name);
    expect(schemas).toEqual(
      expect.arrayContaining([
        { name: 'app', isSystem: false },
        { name: 'public', isSystem: false },
        { name: 'pg_catalog', isSystem: true },
        { name: 'information_schema', isSystem: true },
      ]),
    );
    expect(schemas.some((s) => /^pg_(toast|temp)/.test(s.name))).toBe(false);
  });

  it('refuses another database', async () => {
    await expect(session.introspector.schemas('postgres')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('lists every object kind of a schema', async () => {
    const nodes = await session.introspector.objects({ database: db.name, schema: 'app' });
    const names = nodes.map((n) => `${n.ref.kind}:${n.ref.name}`);
    expect(names).toEqual(
      expect.arrayContaining([
        'table:customers',
        'table:orders',
        'table:events',
        'partition:events_2026',
        'view:big_orders',
        'materializedView:order_totals',
        'foreignTable:remote',
        'sequence:counter',
        'sequence:orders_id_seq',
        'function:add',
        'procedure:reset',
        'trigger:orders_trg',
        'type:mood',
        'type:positive',
        'type:pair',
        'index:orders_status_idx',
      ]),
    );
    expect(names).not.toContain('type:customers');
    expect(names).not.toContain('table:elsewhere');
    const byName = (name: string) => nodes.find((n) => n.ref.name === name);
    expect(byName('events_2026')?.parentName).toBe('events');
    const triggers = nodes.filter((n) => n.ref.name === 'orders_trg');
    expect(triggers.map((n) => [n.parentName, n.ref.signature])).toEqual([
      ['notes', 'notes'],
      ['orders', 'orders'],
    ]);
    expect(nodes.filter((n) => n.ref.name === 'add').map((n) => n.ref.signature)).toEqual([
      'a integer, b integer',
      'a numeric, b numeric',
    ]);
    expect(byName('customers')).toMatchObject({ comment: 'Customers', rowEstimate: 3 });
    expect(typeof byName('customers')?.sizeBytes).toBe('number');
    expect(byName('orders')?.rowEstimate).toBeUndefined();
  });

  it('filters objects by kind and lists every user schema without one', async () => {
    const views = await session.introspector.objects({ database: db.name, schema: 'app' }, ['view']);
    expect(views.map((n) => n.ref.name)).toEqual(['big_orders']);
    const all = await session.introspector.objects({ database: db.name, schema: null }, ['table']);
    expect(all.map((n) => `${n.ref.schema}.${n.ref.name}`)).toEqual(
      expect.arrayContaining(['app.customers', 'other.elsewhere']),
    );
    expect(all.some((n) => n.ref.schema === 'pg_catalog')).toBe(false);
  });

  it('describes a table: columns, keys, comment, references and info', async () => {
    const s = await session.introspector.table(at('customers'));
    const col = (name: string) => s.columns.find((c) => c.name === name);
    expect(s.columns.map((c) => c.name)).toEqual([
      'id',
      'email',
      'name',
      'mood',
      'score',
      'tags',
      'full_name',
      'created',
      'level',
    ]);
    expect(col('id')).toMatchObject({
      identity: 'always',
      autoIncrement: true,
      isPrimaryKey: true,
      nullable: false,
    });
    expect(col('email')).toMatchObject({
      dataType: 'character varying(255)',
      baseType: 'varchar',
      length: 255,
      comment: 'Login',
    });
    expect(col('name')?.collation).toBe('C');
    expect(col('mood')).toMatchObject({ enumValues: ['sad', 'ok', 'happy'] });
    expect(col('mood')?.default).toMatch(/^'ok'::(app\.)?mood$/);
    expect(col('score')).toMatchObject({ precision: 10, scale: 2 });
    expect(col('tags')).toMatchObject({ dataType: 'text[]', baseType: 'text[]' });
    expect(col('full_name')).toMatchObject({
      generated: { expression: 'upper(name)', stored: true },
      default: null,
    });
    expect(col('created')).toMatchObject({ precision: 3, default: 'now()' });
    expect(s.primaryKey).toEqual(['id']);
    expect(s.uniques).toEqual([{ name: 'customers_email_key', columns: ['email'] }]);
    expect(s.referencedBy).toEqual([
      { schema: 'app', table: 'orders', name: 'orders_customer_id_fkey', columns: ['customer_id'] },
    ]);
    expect(s.comment).toBe('Customers');
    expect(s.info).toMatchObject({ owner: 'postgres', persistence: 'permanent', rowEstimate: '3' });
    expect(s.info['totalSize']).toMatch(/\d+ (bytes|kB)/);
  });

  it('describes foreign keys, checks, indexes and triggers', async () => {
    const s = await session.introspector.table(at('orders'));
    expect(s.foreignKeys).toEqual([
      {
        name: 'orders_customer_id_fkey',
        columns: ['customer_id'],
        referencedSchema: 'app',
        referencedTable: 'customers',
        referencedColumns: ['id'],
        onUpdate: 'restrict',
        onDelete: 'cascade',
      },
    ]);
    expect(s.columns.find((c) => c.name === 'customer_id')?.foreignKey).toEqual({
      schema: 'app',
      table: 'customers',
      column: 'id',
    });
    expect(s.columns.find((c) => c.name === 'id')).toMatchObject({ autoIncrement: true, identity: null });
    expect(s.checks).toEqual([
      { name: 'orders_total_check', expression: expect.stringContaining('total >=') as string },
    ]);
    expect(s.uniques).toEqual([{ name: 'orders_status_total_key', columns: ['status', 'total'] }]);
    const index = s.indexes.find((i) => i.name === 'orders_status_idx');
    expect(index).toEqual({
      name: 'orders_status_idx',
      columns: [
        { name: 'status', expression: null, order: 'desc' },
        { name: null, expression: 'lower(status)', order: 'asc' },
      ],
      unique: false,
      primary: false,
      method: 'btree',
      where: 'status IS NOT NULL',
    });
    expect(s.indexes.find((i) => i.primary)?.name).toBe('orders_pkey');
    expect(s.triggers).toEqual([
      {
        name: 'orders_trg',
        timing: 'BEFORE',
        events: ['UPDATE'],
        definition: expect.stringContaining('CREATE TRIGGER orders_trg') as string,
        enabled: false,
      },
    ]);
  });

  it('describes views, materialized views and partitioned tables', async () => {
    const view = await session.introspector.table(at('big_orders', 'view'));
    expect(view.ref.kind).toBe('view');
    expect(view.definition).toContain('total > 100');
    const matview = await session.introspector.table(at('order_totals', 'materializedView'));
    expect(matview.definition).toMatch(/sum\((orders\.)?total\)/);
    const events = await session.introspector.table(at('events'));
    expect(events.info['partitionKey']).toBe('RANGE (at)');
    const partition = await session.introspector.table(at('events_2026', 'partition'));
    expect(partition.ref.kind).toBe('partition');
    expect(partition.info['partitionBound']).toContain('2026-01-01');
  });

  it('reports NOT_FOUND for a missing table', async () => {
    await expect(session.introspector.table(at('nope'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('writes DDL for views, routines, sequences, types, triggers and indexes', async () => {
    const ddl = (name: string, kind: ObjectRef['kind'], signature?: string) =>
      session.introspector.ddl(signature === undefined ? at(name, kind) : { ...at(name, kind), signature });
    expect(await ddl('big_orders', 'view')).toMatch(/^CREATE OR REPLACE VIEW "app"\."big_orders" AS\n/);
    expect(await ddl('order_totals', 'materializedView')).toMatch(/\nWITH DATA;$/);
    const add = await ddl('add', 'function', 'a integer, b integer');
    expect(add).toContain('CREATE OR REPLACE FUNCTION app.add(a integer, b integer)');
    expect(add).not.toContain('numeric');
    expect(await ddl('reset', 'procedure')).toContain('CREATE OR REPLACE PROCEDURE app.reset()');
    expect(await ddl('counter', 'sequence')).toBe(
      'CREATE SEQUENCE "app"."counter" AS integer INCREMENT BY 5 MINVALUE 1 MAXVALUE 1000 START WITH 10 CACHE 2 CYCLE;',
    );
    expect(await ddl('mood', 'type')).toBe(
      `CREATE TYPE "app"."mood" AS ENUM (\n    'sad',\n    'ok',\n    'happy'\n);`,
    );
    expect(await ddl('positive', 'type')).toMatch(
      /^CREATE DOMAIN "app"."positive" AS integer DEFAULT 1 NOT NULL\n {4}CONSTRAINT "positive_check" CHECK/,
    );
    expect(await ddl('pair', 'type')).toBe(
      'CREATE TYPE "app"."pair" AS (\n    "a" integer,\n    "b" text\n);',
    );
    const trigger = await ddl('orders_trg', 'trigger', 'orders');
    expect(trigger).toContain('ON app.orders');
    expect(trigger).not.toContain('app.notes');
    expect(trigger).toContain('DISABLE TRIGGER "orders_trg"');
    expect(await ddl('orders_status_idx', 'index')).toMatch(/^CREATE INDEX orders_status_idx ON app\.orders/);
    expect(await ddl('remote', 'foreignTable')).toContain('CREATE FOREIGN TABLE "app"."remote"');
  });

  it('recreates every table from its DDL with the same structure (acceptance criterion 4)', async () => {
    const copy = await scratchDatabase(server, 'pg-introspect-copy');
    const target = await copy.connect({ options: { search_path: 'app, public' } });
    try {
      await run(target, 'CREATE SCHEMA app');
      for (const type of ['mood', 'positive'])
        await run(target, await session.introspector.ddl(at(type, 'type')));
      const tables = ['customers', 'orders', 'serials', 'events', 'events_2026'];
      const { splitStatements } = await import('@suite/sql-tools');
      for (const name of tables) {
        const ddl = await session.introspector.ddl(at(name));
        for (const statement of splitStatements(ddl, 'postgres')) await run(target, statement.text);
      }
      for (const name of tables) {
        const original = await session.introspector.table(at(name));
        const recreated = await target.introspector.table({ ...at(name), database: copy.name });
        expect(shape(recreated)).toEqual(shape(original));
      }
    } finally {
      await target.close();
      await copy.drop();
    }
  });

  it('gives completion data: columns for the search path, names elsewhere, functions', async () => {
    const completion = await session.introspector.completion({ database: db.name, schema: null });
    expect(completion.defaultSchema).toBe('app');
    expect(completion.schemas).toEqual(expect.arrayContaining(['app', 'other', 'public']));
    expect(completion.truncated).toBe(false);
    const customers = completion.tables.find((t) => t.schema === 'app' && t.name === 'customers');
    expect(customers?.columns?.slice(0, 2)).toEqual([
      { name: 'id', dataType: 'integer' },
      { name: 'email', dataType: 'character varying(255)' },
    ]);
    expect(completion.tables.find((t) => t.name === 'elsewhere')).toEqual({
      schema: 'other',
      name: 'elsewhere',
      kind: 'table',
      columns: null,
    });
    expect(completion.functions).toEqual(
      expect.arrayContaining([{ schema: 'app', name: 'add', signature: 'a integer, b integer' }]),
    );
  });

  it('caps the completion payload and keeps the default schema first', async () => {
    const scope = { database: db.name, schema: null };
    const full = Buffer.byteLength(JSON.stringify(await session.introspector.completion(scope)));
    const cap = full - 50;
    const completion = await new PostgresIntrospector(session.catalog, cap).completion(scope);
    expect(completion.truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(completion))).toBeLessThanOrEqual(cap);
    expect(completion.tables.some((t) => t.columns === null && t.schema === 'app')).toBe(true);
    const withColumns = completion.tables.filter((t) => t.columns !== null);
    expect(withColumns.length).toBeGreaterThan(0);
    expect(withColumns.map((t) => t.schema)).toEqual(withColumns.map(() => 'app'));
  });

  it('lists user-defined types', async () => {
    const types = await session.introspector.types(db.name);
    expect(types).toEqual(
      expect.arrayContaining([
        { name: 'mood', category: 'enum', params: 'none', userDefined: true },
        { name: 'positive', category: 'numeric', params: 'none', userDefined: true },
        { name: 'pair', category: 'other', params: 'none', userDefined: true },
      ]),
    );
  });

  it('estimates row counts', async () => {
    expect(await session.introspector.estimateCount(at('customers'))).toBe(3);
    expect(await session.introspector.estimateCount(at('big_orders', 'view'))).toBeNull();
  });
});
