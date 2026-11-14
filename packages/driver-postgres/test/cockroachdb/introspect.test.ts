import type { ObjectRef } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { Catalog } from '#driver-postgres/introspect/catalog';
import { POSTGRES_CATALOG_SQL } from '#driver-postgres/introspect/sql';
import type { ColumnRow, ConstraintRow, IndexRow, TableCatalog } from '#driver-postgres/introspect/table';
import { COCKROACH_ACTIVITY_SQL } from '#driver-postgres/profiles/cockroachdb/activity';
import { COCKROACH_CATALOG_SQL } from '#driver-postgres/profiles/cockroachdb/catalog-sql';
import { CockroachIntrospector } from '#driver-postgres/profiles/cockroachdb/introspector';
import { cockroachStructure } from '#driver-postgres/profiles/cockroachdb/table';

// Introspection over CockroachDB's catalogs (WP 5.6 plan §2.2, Task 4.2): the queries that differ from Postgres's,
// the hidden rowid key, unique_rowid() keys, and DDL from SHOW CREATE.

/** Functions and settings CockroachDB 25.4 doesn't have: a query naming one fails, even in a branch that never runs. */
const MISSING = [
  'pg_total_relation_size',
  'pg_partition_tree',
  'pg_indexam_has_property',
  'pg_get_triggerdef',
  'block_size',
  'pg_blocking_pids',
];

const ref = (name: string, kind: ObjectRef['kind'] = 'table', signature?: string): ObjectRef => ({
  connectionId: '',
  database: 'shop',
  schema: 'public',
  name,
  kind,
  ...(signature === undefined ? {} : { signature }),
});

const RELATION = {
  oid: '104',
  schema: 'public',
  name: 't',
  relkind: 'r',
  isPartition: null,
  persistence: 'p',
  owner: 'root',
  tablespace: null,
  comment: null,
  reltuples: null,
  partitionKey: null,
  partitionBound: null,
  parentSchema: null,
  parentName: null,
  totalBytes: null,
  definition: null,
  options: null,
  foreignServer: null,
  foreignOptions: null,
};

const column = (name: string, overrides: Partial<ColumnRow & { hidden: boolean }> = {}) => ({
  num: 1,
  name,
  dataType: 'bigint',
  typname: 'int8',
  elementType: null,
  typmod: -1,
  notNull: true,
  default: null,
  identity: '',
  generated: '',
  collation: null,
  collationSql: null,
  comment: null,
  enumValues: null,
  hidden: false,
  ...overrides,
});

const constraint = (name: string, type: string, columns: string[]): ConstraintRow => ({
  name,
  type,
  definition: `${type === 'p' ? 'PRIMARY KEY' : 'UNIQUE'} (${columns.join(', ')})`,
  expression: null,
  columns,
  refSchema: null,
  refTable: null,
  refColumns: [],
  onUpdate: 'a',
  onDelete: 'a',
  inherited: false,
});

const index = (name: string, columns: string[], primary = false): IndexRow => ({
  name,
  unique: primary,
  primary,
  method: null as unknown as string,
  where: null,
  definition: `CREATE INDEX ${name} ON public.t USING btree (${columns.join(', ')})`,
  ordered: true,
  columns: columns.map((c) => ({ name: c, expression: null, desc: false })),
  constraint: primary,
  inherited: false,
});

/** A Catalog that answers by query text, and records what it was asked. */
function fakeCatalog(answer: (sql: string, params: unknown[]) => unknown[]) {
  const asked: { sql: string; params: unknown[] }[] = [];
  const catalog: Catalog = {
    database: 'shop',
    standardStrings: true,
    rows: <T>(sql: string, params: unknown[] = []) => {
      asked.push({ sql, params });
      return Promise.resolve(answer(sql, params) as T[]);
    },
  };
  return { catalog, asked };
}

const tableAnswers = (overrides: Partial<Record<keyof typeof COCKROACH_CATALOG_SQL, unknown[]>> = {}) => {
  const answers = new Map<string, unknown[]>(
    Object.entries({
      RELATION: [RELATION],
      COLUMNS: [column('a'), column('rowid', { num: 2, default: 'unique_rowid()', hidden: true })],
      CONSTRAINTS: [constraint('t_pkey', 'p', ['rowid'])],
      INDEXES: [index('t_pkey', ['rowid'], true)],
      TABLE_TRIGGERS: [],
      REFERENCED_BY: [],
      SEQUENCES: [],
      ...overrides,
    }).map(([key, rows]) => [COCKROACH_CATALOG_SQL[key as keyof typeof COCKROACH_CATALOG_SQL], rows]),
  );
  return (sql: string) => answers.get(sql) ?? [];
};

describe('COCKROACH_CATALOG_SQL', () => {
  it('names nothing CockroachDB lacks, in its catalog queries or its activity queries', () => {
    for (const [name, sql] of Object.entries({ ...COCKROACH_CATALOG_SQL, ...COCKROACH_ACTIVITY_SQL }))
      for (const missing of MISSING) expect(sql, `${name} names ${missing}`).not.toContain(missing);
  });

  it('replaces only the queries that differ, and keeps the rest of Postgres’s as they are', () => {
    const replaced = Object.keys(POSTGRES_CATALOG_SQL).filter(
      (key) =>
        COCKROACH_CATALOG_SQL[key as keyof typeof COCKROACH_CATALOG_SQL] !==
        POSTGRES_CATALOG_SQL[key as keyof typeof POSTGRES_CATALOG_SQL],
    );
    expect(replaced.sort()).toEqual(
      [
        'COLUMNS',
        'COMPLETION_COLUMNS',
        'DDL_TRIGGER',
        'ESTIMATE',
        'INDEXES',
        'RELATION',
        'RELATIONS',
        'SCHEMAS',
        'TABLE_TRIGGERS',
      ].sort(),
    );
  });

  it('marks hidden columns, leaves them out of completion, and counts crdb_internal as a system schema', () => {
    expect(COCKROACH_CATALOG_SQL.COLUMNS).toContain('a.attishidden AS hidden');
    expect(COCKROACH_CATALOG_SQL.COMPLETION_COLUMNS).toContain('NOT a.attishidden');
    expect(COCKROACH_CATALOG_SQL.SCHEMAS).toContain("'crdb_internal', 'pg_extension'");
    expect(COCKROACH_CATALOG_SQL.INDEXES).toContain("nullif(am.amname, 'prefix') AS method");
  });
});

describe('CockroachIntrospector', () => {
  it('sends CockroachDB’s queries for a table', async () => {
    const { catalog, asked } = fakeCatalog(tableAnswers());
    await new CockroachIntrospector(catalog).table(ref('t'));
    const sent = new Set(asked.map((query) => query.sql));
    for (const key of ['RELATION', 'COLUMNS', 'INDEXES', 'TABLE_TRIGGERS'] as const)
      expect(sent.has(COCKROACH_CATALOG_SQL[key]), key).toBe(true);
  });

  it('reads each trigger’s definition with SHOW CREATE TRIGGER', async () => {
    const { catalog, asked } = fakeCatalog((sql) => {
      if (sql.includes('SHOW CREATE TRIGGER'))
        return [{ create_statement: 'CREATE TRIGGER trg BEFORE UPDATE …' }];
      return tableAnswers({
        TABLE_TRIGGERS: [{ name: 'trg', type: 23, definition: null, enabled: true, inherited: false }],
      })(sql);
    });
    const structure = await new CockroachIntrospector(catalog).table(ref('t'));
    expect(asked.map((query) => query.sql)).toContain(
      'SELECT create_statement FROM [SHOW CREATE TRIGGER "trg" ON "public"."t"]',
    );
    expect(structure.triggers).toEqual([
      {
        name: 'trg',
        timing: 'BEFORE',
        events: ['INSERT', 'UPDATE'],
        definition: 'CREATE TRIGGER trg BEFORE UPDATE …',
        enabled: true,
      },
    ]);
  });

  it('gives a table’s DDL as SHOW CREATE TABLE writes it', async () => {
    const statement =
      'CREATE TABLE public.t (\n\ta INT8 NOT NULL,\n\tCONSTRAINT t_pkey PRIMARY KEY (rowid ASC)\n);';
    const { catalog, asked } = fakeCatalog((sql) =>
      sql.startsWith('SELECT create_statement') ? [{ create_statement: statement }] : tableAnswers()(sql),
    );
    expect(await new CockroachIntrospector(catalog).ddl(ref('t'))).toBe(statement);
    expect(asked.at(-1)?.sql).toBe('SELECT create_statement FROM [SHOW CREATE TABLE "public"."t"]');
  });

  it('uses SHOW CREATE for views, sequences, functions and procedures, with the name quoted', async () => {
    const { catalog, asked } = fakeCatalog((sql) =>
      sql.startsWith('SELECT create_statement')
        ? [{ create_statement: 'CREATE …' }]
        : tableAnswers({ RELATION: [{ ...RELATION, name: 'we"ird', relkind: 'v' }] })(sql),
    );
    const introspector = new CockroachIntrospector(catalog);
    await introspector.ddl(ref('we"ird', 'view'));
    await introspector.ddl(ref('s', 'sequence'));
    await introspector.ddl(ref('f', 'function', 'integer, integer'));
    await introspector.ddl(ref('p', 'procedure', ''));
    expect(
      asked.map((query) => query.sql).filter((sql) => sql.startsWith('SELECT create_statement')),
    ).toEqual([
      'SELECT create_statement FROM [SHOW CREATE VIEW "public"."we""ird"]',
      'SELECT create_statement FROM [SHOW CREATE SEQUENCE "public"."s"]',
      'SELECT create_statement FROM [SHOW CREATE FUNCTION "public"."f"]',
      'SELECT create_statement FROM [SHOW CREATE PROCEDURE "public"."p"]',
    ]);
  });

  it('says a table that isn’t there doesn’t exist, before asking for its DDL', async () => {
    const { catalog, asked } = fakeCatalog(() => []);
    await expect(new CockroachIntrospector(catalog).ddl(ref('gone'))).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(asked.some((query) => query.sql.startsWith('SELECT create_statement'))).toBe(false);
  });

  it('gives a trigger’s DDL from SHOW CREATE TRIGGER on its table', async () => {
    const { catalog, asked } = fakeCatalog((sql) =>
      sql === COCKROACH_CATALOG_SQL.DDL_TRIGGER
        ? [{ definition: null, enabled: false, schema: 'public', table: 't', name: 'trg' }]
        : [{ create_statement: 'CREATE TRIGGER trg …' }],
    );
    expect(await new CockroachIntrospector(catalog).ddl(ref('trg', 'trigger', 't'))).toBe(
      'CREATE TRIGGER trg …\n\nALTER TABLE "public"."t" DISABLE TRIGGER "trg";',
    );
    expect(asked[0]).toEqual({ sql: COCKROACH_CATALOG_SQL.DDL_TRIGGER, params: ['public', 'trg', 't'] });
    expect(asked[1]?.sql).toBe('SELECT create_statement FROM [SHOW CREATE TRIGGER "trg" ON "public"."t"]');
  });

  it('keeps Postgres’s DDL for indexes, types, schemas and databases', async () => {
    const { catalog, asked } = fakeCatalog((sql) =>
      sql === COCKROACH_CATALOG_SQL.DDL_INDEX ? [{ definition: 'CREATE INDEX i ON t (a)' }] : [],
    );
    expect(await new CockroachIntrospector(catalog).ddl(ref('i', 'index'))).toBe('CREATE INDEX i ON t (a);');
    expect(await new CockroachIntrospector(catalog).ddl(ref('public', 'schema'))).toBe(
      'CREATE SCHEMA "public";',
    );
    expect(asked.map((query) => query.sql)).toEqual([COCKROACH_CATALOG_SQL.DDL_INDEX]);
  });
});

describe('cockroachStructure', () => {
  const catalog = (overrides: Partial<TableCatalog> = {}): TableCatalog => ({
    relation: RELATION as unknown as TableCatalog['relation'],
    columns: [column('a'), column('rowid', { num: 2, default: 'unique_rowid()', hidden: true })],
    constraints: [constraint('t_pkey', 'p', ['rowid'])],
    indexes: [index('t_pkey', ['rowid'], true)],
    triggers: [],
    referencedBy: [],
    sequences: [],
    ...overrides,
  });

  it('leaves out the hidden rowid, and the key and index over it, so a table without a key has none (Q6)', () => {
    const structure = cockroachStructure('shop', catalog());
    expect(structure.columns.map((c) => c.name)).toEqual(['a']);
    expect(structure.primaryKey).toBeNull();
    expect(structure.indexes).toEqual([]);
  });

  it('keeps a key or index that has a visible column', () => {
    const structure = cockroachStructure(
      'shop',
      catalog({
        constraints: [constraint('t_a_rowid_key', 'u', ['a', 'rowid'])],
        indexes: [index('t_a_idx', ['a', 'rowid'])],
      }),
    );
    expect(structure.uniques).toEqual([{ name: 't_a_rowid_key', columns: ['a', 'rowid'] }]);
    expect(structure.indexes.map((i) => i.name)).toEqual(['t_a_idx']);
  });

  it('counts an identity column as generated, without the nextval(…) default CockroachDB lists for it', () => {
    const structure = cockroachStructure(
      'shop',
      catalog({
        columns: [column('id', { identity: 'd', default: "nextval('public.t_id_seq'::REGCLASS)" })],
        constraints: [constraint('t_pkey', 'p', ['id'])],
        indexes: [index('t_pkey', ['id'], true)],
      }),
    );
    expect(structure.columns[0]).toMatchObject({
      name: 'id',
      autoIncrement: true,
      identity: 'byDefault',
      default: null,
    });
    expect(structure.primaryKey).toEqual(['id']);
  });

  it('counts a unique_rowid() default as generated, so the key can be left empty on insert', () => {
    const structure = cockroachStructure(
      'shop',
      catalog({
        columns: [column('id', { default: 'unique_rowid()' }), column('b', { num: 2, default: '42' })],
        constraints: [constraint('t_pkey', 'p', ['id'])],
        indexes: [index('t_pkey', ['id'], true)],
      }),
    );
    expect(structure.columns.map((c) => [c.name, c.autoIncrement])).toEqual([
      ['id', true],
      ['b', false],
    ]);
  });
});
