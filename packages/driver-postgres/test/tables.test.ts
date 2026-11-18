import type { ObjectRef } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { Catalog } from '#driver-postgres/introspect/catalog';
import { POSTGRES_CATALOG_SQL as P, tablesSql } from '#driver-postgres/introspect/sql';
import type {
  ColumnRow,
  ConstraintRow,
  RelationFacts,
  SequenceRow,
  TableCatalog,
} from '#driver-postgres/introspect/table';
import { PostgresIntrospector } from '#driver-postgres/introspector';
import { CockroachIntrospector } from '#driver-postgres/profiles/cockroachdb/introspector';

// `tables(scope)` (WP 5.12, DIFF-4): every table and view of a scope in a fixed number of catalog queries, each the
// same TableStructure `table(ref)` builds. A fake catalog answers the per-table queries for one oid and the bulk
// queries for an array of them, from the same rows.

const BULK = tablesSql(P);

const relation = (oid: string, name: string, relkind = 'r'): RelationFacts => ({
  oid,
  schema: 'public',
  name,
  relkind,
  isPartition: false,
  persistence: 'p',
  owner: 'postgres',
  tablespace: null,
  comment: null,
  reltuples: 10,
  partitionKey: null,
  partitionBound: null,
  parentSchema: null,
  parentName: null,
  totalBytes: relkind === 'v' ? null : '8192',
  definition: relkind === 'v' ? ' SELECT 1;' : null,
  options: null,
  foreignServer: null,
  foreignOptions: null,
});

const column = (num: number, name: string, extra: Partial<ColumnRow> = {}): ColumnRow => ({
  num,
  name,
  dataType: 'integer',
  typname: 'int4',
  elementType: null,
  typmod: -1,
  notNull: false,
  default: null,
  identity: '',
  generated: '',
  collation: null,
  collationSql: null,
  comment: null,
  enumValues: null,
  ...extra,
});

const constraint = (name: string, type: string, columns: string[], refTable: string | null = null) =>
  ({
    name,
    type,
    definition: '',
    expression: null,
    columns,
    refSchema: refTable === null ? null : 'public',
    refTable,
    refColumns: refTable === null ? [] : ['id'],
    onUpdate: 'a',
    onDelete: 'c',
    inherited: false,
  }) satisfies ConstraintRow;

const sequence = (column: string, name: string): SequenceRow => ({
  column,
  schema: 'public',
  name,
  type: 'integer',
  start: '1',
  increment: '1',
  min: '1',
  max: '2147483647',
  cache: '1',
  cycle: false,
});

/** customers, orders (a foreign key to customers, a serial id) and a view, plus `extra` more plain tables. */
function schema(extra = 0): TableCatalog[] {
  const customers: TableCatalog = {
    relation: relation('10', 'customers'),
    columns: [column(1, 'id', { notNull: true }), column(2, 'email', { dataType: 'text', typname: 'text' })],
    constraints: [
      constraint('customers_pkey', 'p', ['id']),
      constraint('customers_email_key', 'u', ['email']),
    ],
    indexes: [
      {
        name: 'customers_pkey',
        unique: true,
        primary: true,
        method: 'btree',
        where: null,
        definition: '',
        ordered: true,
        columns: [{ name: 'id', expression: null, desc: false }],
        constraint: true,
        inherited: false,
      },
    ],
    triggers: [
      { name: 'audit', type: 1 | 4, definition: 'CREATE TRIGGER audit …', enabled: true, inherited: false },
    ],
    referencedBy: [
      { schema: 'public', table: 'orders', name: 'orders_customer_fkey', columns: ['customer_id'] },
    ],
    sequences: [],
  };
  const orders: TableCatalog = {
    relation: relation('11', 'orders'),
    columns: [
      column(1, 'id', { notNull: true, default: "nextval('orders_id_seq'::regclass)" }),
      column(2, 'customer_id'),
    ],
    constraints: [
      constraint('orders_customer_fkey', 'f', ['customer_id'], 'customers'),
      constraint('orders_pkey', 'p', ['id']),
    ],
    indexes: [],
    triggers: [],
    referencedBy: [],
    sequences: [sequence('id', 'orders_id_seq')],
  };
  const view: TableCatalog = {
    relation: relation('12', 'recent', 'v'),
    columns: [column(1, 'id')],
    constraints: [],
    indexes: [],
    triggers: [],
    referencedBy: [],
    sequences: [],
  };
  const extras = Array.from({ length: extra }, (_, i): TableCatalog => ({
    relation: relation(String(100 + i), `extra_${i}`),
    columns: [column(1, 'id'), column(2, 'customer_id')],
    constraints: [constraint(`extra_${i}_fkey`, 'f', ['customer_id'], 'customers')],
    indexes: [],
    triggers: [],
    referencedBy: [],
    sequences: [],
  }));
  return [customers, orders, view, ...extras];
}

/** The per-table query for each part of a TableCatalog, and its bulk form. */
const PARTS = [
  ['columns', P.COLUMNS, BULK.COLUMNS],
  ['constraints', P.CONSTRAINTS, BULK.CONSTRAINTS],
  ['indexes', P.INDEXES, BULK.INDEXES],
  ['triggers', P.TABLE_TRIGGERS, BULK.TABLE_TRIGGERS],
  ['referencedBy', P.REFERENCED_BY, BULK.REFERENCED_BY],
  ['sequences', P.SEQUENCES, BULK.SEQUENCES],
] as const;

/** A Catalog over `tables` that answers the per-table and the bulk queries, and counts what it was asked. */
function fakeCatalog(tables: TableCatalog[]) {
  const asked: string[] = [];
  const byOid = new Map(tables.map((t) => [t.relation.oid, t]));
  const answer = (sql: string, params: unknown[]): unknown[] => {
    if (sql === P.RELATION) return tables.filter((t) => t.relation.name === params[1]).map((t) => t.relation);
    if (sql === BULK.RELATIONS) return tables.map((t) => t.relation);
    for (const [part, single, bulk] of PARTS) {
      if (sql === single) return byOid.get(params[0] as string)?.[part] ?? [];
      // Sorted as one result set, the way a query's ORDER BY interleaves the relations' rows.
      if (sql === bulk)
        return (params[0] as string[])
          .flatMap((oid) =>
            (byOid.get(oid)?.[part] ?? []).map((row, i) => ({ i, row: { rel: oid, ...row } })),
          )
          .sort((a, b) => a.i - b.i)
          .map(({ row }) => row);
    }
    throw new Error(`unexpected query: ${sql.slice(0, 60)}`);
  };
  const catalog: Catalog = {
    database: 'shop',
    standardStrings: true,
    rows: <T>(sql: string, params: unknown[] = []) => {
      asked.push(sql);
      return Promise.resolve(answer(sql, params) as T[]);
    },
  };
  return { catalog, asked };
}

const scope = { database: null, schema: 'public' };

const label = (ref: ObjectRef) => `${ref.kind}:${ref.name}`;

describe('tablesSql', () => {
  it("is each per-table query over an array of relations, each row naming its relation's oid", () => {
    expect(BULK.COLUMNS).toBe(
      `SELECT a.attrelid::text AS rel, ${P.COLUMNS.slice('SELECT '.length)}`.replace(
        'a.attrelid = $1::oid',
        'a.attrelid = ANY($1::oid[])',
      ),
    );
    for (const [, , bulk] of PARTS) {
      expect(bulk).toMatch(/^SELECT \S+::text AS rel, /);
      expect(bulk).toContain(' = ANY($1::oid[])');
      expect(bulk).not.toMatch(/= \$1::oid(?!\[)/);
    }
  });

  it("reads the scope's tables, views and materialized views, without partitions or foreign tables", () => {
    expect(BULK.RELATIONS.startsWith(P.RELATION.slice(0, P.RELATION.indexOf('\nWHERE ')))).toBe(true);
    expect(BULK.RELATIONS).toContain(`c.relkind IN ('r', 'p', 'v', 'm') AND NOT c.relispartition`);
    expect(BULK.RELATIONS).not.toContain('$2');
  });

  it('fails loudly when a per-table query no longer has the filter it rewrites', () => {
    expect(() => tablesSql({ ...P, COLUMNS: 'SELECT 1' })).toThrow(/a\.attrelid = \$1::oid/);
  });
});

describe('PostgresIntrospector.tables', () => {
  it('returns every table and view of the scope as table(ref) does', async () => {
    const { catalog } = fakeCatalog(schema());
    const introspector = new PostgresIntrospector(catalog);
    const structures = await introspector.tables!(scope);
    expect(structures.map((s) => label(s.ref))).toEqual(['table:customers', 'table:orders', 'view:recent']);
    for (const structure of structures)
      expect(structure, label(structure.ref)).toEqual(await introspector.table(structure.ref));
    // The parts reached the right tables, without the `rel` the bulk rows carry.
    const [customers, orders] = structures;
    expect(customers?.referencedBy).toEqual([
      { schema: 'public', table: 'orders', name: 'orders_customer_fkey', columns: ['customer_id'] },
    ]);
    expect(customers?.triggers.map((t) => t.name)).toEqual(['audit']);
    expect(orders?.columns[0]?.autoIncrement).toBe(true);
    expect(orders?.foreignKeys.map((f) => f.referencedTable)).toEqual(['customers']);
  });

  it('sends seven statements however many tables the scope holds (DIFF-4)', async () => {
    const count = async (extra: number) => {
      const { catalog } = fakeCatalog(schema(extra));
      let statements = 0;
      const structures = await new PostgresIntrospector(catalog).tables!(scope, {
        onStatement: () => statements++,
      });
      expect(structures).toHaveLength(3 + extra);
      return statements;
    };
    expect(await count(0)).toBe(7);
    expect(await count(500)).toBe(7);
  });

  it('sends one statement for an empty scope', async () => {
    const { catalog, asked } = fakeCatalog([]);
    expect(await new PostgresIntrospector(catalog).tables!(scope)).toEqual([]);
    expect(asked).toEqual([BULK.RELATIONS]);
  });

  it('rejects a scope in another database', async () => {
    const { catalog } = fakeCatalog(schema());
    await expect(
      new PostgresIntrospector(catalog).tables!({ database: 'other', schema: null }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it("isn't offered by CockroachDB, whose structures differ from Postgres's: it reads tables one by one", () => {
    const { catalog } = fakeCatalog([]);
    expect(new CockroachIntrospector(catalog).tables).toBeUndefined();
  });
});
