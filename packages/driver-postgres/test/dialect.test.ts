import type {
  ColumnDef,
  ColumnDefinition,
  FilterCondition,
  FilterGroup,
  ObjectRef,
  TableDefinition,
  TableStructure,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createPostgresDialect } from '../src/dialect';
import { postgresDescriptor } from '../src/descriptor';

const dialect = createPostgresDialect({ standardStrings: true });
const legacy = createPostgresDialect({ standardStrings: false });
const unknown = createPostgresDialect({ standardStrings: null });

const ref = (name: string, kind: ObjectRef['kind'] = 'table', schema: string | null = 'app'): ObjectRef => ({
  connectionId: '',
  database: 'db',
  schema,
  name,
  kind,
});

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
};

describe('identifiers', () => {
  it('quotes every identifier, doubling quotes', () => {
    expect(dialect.quoteIdentifier('id')).toBe('"id"');
    expect(dialect.quoteIdentifier('Weird "Name" Tbl')).toBe('"Weird ""Name"" Tbl"');
    expect(dialect.qualify(ref('t'))).toBe('"app"."t"');
    expect(dialect.qualify(ref('t', 'table', null))).toBe('"t"');
  });

  it('describes itself', () => {
    expect(dialect).toMatchObject({
      engine: 'postgres',
      sqlToolsDialect: 'postgres',
      formatterLanguage: 'postgresql',
    });
    expect(dialect.explain('SELECT 1')).toBe('EXPLAIN SELECT 1');
  });

  it('is what the descriptor creates, with the session settings when the server carries them', () => {
    const fromDescriptor = postgresDescriptor.createDialect({
      version: 'PostgreSQL 18.0',
      versionNumber: 180000,
      flavor: null,
    });
    expect(fromDescriptor.literal('a\\b')).toBe("E'a\\\\b'");
    const withSettings = postgresDescriptor.createDialect({
      version: 'PostgreSQL 18.0',
      versionNumber: 180000,
      flavor: null,
      standardStrings: true,
    } as never);
    expect(withSettings.literal('a\\b')).toBe("E'a\\\\b'");
    expect(postgresDescriptor.createDialect(null).literal('x')).toBe("'x'");
  });
});

describe('literals', () => {
  it('writes strings with doubled quotes, and E strings when backslashes need it', () => {
    expect(dialect.literal("it's")).toBe("'it''s'");
    // A string with a backslash is always written E'…': it then reads the same whatever the session's
    // standard_conforming_strings is by the time it runs.
    expect(dialect.literal('C:\\path')).toBe("E'C:\\\\path'");
    expect(legacy.literal("C:\\it's")).toBe("E'C:\\\\it''s'");
    expect(legacy.literal('plain')).toBe("'plain'");
    expect(unknown.literal('a\\b')).toBe("E'a\\\\b'");
    expect(dialect.literal('')).toBe("''");
  });

  it('refuses NUL, which Postgres text cannot store', () => {
    expect(codeOf(() => dialect.literal('a\u0000b'))).toBe('INVALID_INPUT');
  });

  it('writes NULL, DEFAULT, booleans and numbers', () => {
    expect(dialect.literal(null)).toBe('NULL');
    expect(dialect.literal({ $default: true })).toBe('DEFAULT');
    expect(dialect.literal(true)).toBe('TRUE');
    expect(dialect.literal(false)).toBe('FALSE');
    expect(dialect.literal(42)).toBe('42');
    expect(dialect.literal(-1.5)).toBe('-1.5');
    expect(dialect.literal(Number.NaN)).toBe("'NaN'");
    expect(dialect.literal(Number.POSITIVE_INFINITY)).toBe("'Infinity'");
  });

  it('validates bigint and decimal text', () => {
    expect(dialect.literal({ $t: 'bigint', v: '9007199254740993' })).toBe('9007199254740993');
    expect(dialect.literal({ $t: 'decimal', v: '-12.50' })).toBe('-12.50');
    expect(dialect.literal({ $t: 'decimal', v: 'NaN' })).toBe("'NaN'::numeric");
    expect(codeOf(() => dialect.literal({ $t: 'bigint', v: '1; DROP TABLE x' }))).toBe('INVALID_INPUT');
    expect(codeOf(() => dialect.literal({ $t: 'decimal', v: '1e5); --' }))).toBe('INVALID_INPUT');
    expect(codeOf(() => dialect.literal({ $t: 'bigint', v: '1.5' }))).toBe('INVALID_INPUT');
  });

  it('quotes dates, times, intervals, JSON and other values', () => {
    expect(dialect.literal({ $t: 'date', v: '2026-09-30' })).toBe("'2026-09-30'");
    expect(dialect.literal({ $t: 'time', v: '13:45:00+02' })).toBe("'13:45:00+02'");
    expect(dialect.literal({ $t: 'timestamp', v: '2026-09-30 14:03:11+00', tz: true })).toBe(
      "'2026-09-30 14:03:11+00'",
    );
    expect(dialect.literal({ $t: 'interval', v: '1 day' })).toBe("'1 day'");
    expect(dialect.literal({ $t: 'json', v: `{"a":"it's"}` })).toBe(`'{"a":"it''s"}'`);
    expect(dialect.literal({ $t: 'other', v: '(1,2)', typeName: 'point' })).toBe("'(1,2)'");
  });

  it('writes bytes as bytea hex, and refuses a preview', () => {
    expect(dialect.literal({ $t: 'binary', size: 2, hex: '00ff' })).toBe("E'\\\\x00ff'::bytea");
    expect(legacy.literal({ $t: 'binary', size: 2, hex: '00ff' })).toBe("E'\\\\x00ff'::bytea");
    expect(dialect.literal({ $t: 'bytes', base64: Buffer.from([1, 2, 255]).toString('base64') })).toBe(
      "E'\\\\x0102ff'::bytea",
    );
    expect(codeOf(() => dialect.literal({ $t: 'binary', size: 100, hex: 'ab'.repeat(64) }))).toBe(
      'INVALID_INPUT',
    );
    expect(codeOf(() => dialect.literal({ $t: 'binary', size: 1, hex: "'x" }))).toBe('INVALID_INPUT');
    expect(codeOf(() => dialect.literal({ $t: 'large', kind: 'text', size: 300000, preview: 'x' }))).toBe(
      'INVALID_INPUT',
    );
  });

  it('writes arrays as array literals, escaping elements', () => {
    expect(dialect.literal({ $t: 'array', v: [1, 2, null] })).toBe("'{1,2,NULL}'");
    expect(dialect.literal({ $t: 'array', v: ['a,b', 'say "hi"', 'back\\slash', "it's", 'NULL', ''] })).toBe(
      `E'{"a,b","say \\\\"hi\\\\"","back\\\\\\\\slash","it''s","NULL",""}'`,
    );
    expect(
      dialect.literal({
        $t: 'array',
        v: [
          { $t: 'array', v: [true, false] },
          {
            $t: 'array',
            v: [
              { $t: 'decimal', v: '1.5' },
              { $t: 'date', v: '2026-01-01' },
            ],
          },
        ],
      }),
    ).toBe(`'{{t,f},{"1.5","2026-01-01"}}'`);
    const column = { dataType: 'integer[]' } as ColumnDef;
    expect(dialect.literal({ $t: 'array', v: [1] }, column)).toBe("'{1}'::integer[]");
  });
});

const condition = (
  column: string | null,
  operator: FilterCondition['operator'],
  value: FilterCondition['value'] = null,
  extra: Partial<FilterCondition> = {},
): FilterCondition => ({ type: 'condition', id: 'c', enabled: true, column, operator, value, ...extra });
const group = (op: 'and' | 'or', items: FilterGroup['items'], enabled = true): FilterGroup => ({
  type: 'group',
  id: 'g',
  enabled,
  op,
  items,
});
const where = async (item: FilterCondition | FilterGroup, d = dialect) =>
  (
    await d.select({
      ref: ref('t'),
      columns: null,
      filters: item.type === 'group' ? item : group('and', [item]),
      sort: [],
      limit: 10,
      offset: 0,
    })
  )
    .replace('SELECT * FROM "app"."t" WHERE ', '')
    .replace(/ LIMIT 10 OFFSET 0$/, '');

describe('select and count', () => {
  it('selects columns with sort, limit and offset', () => {
    expect(
      dialect.select({
        ref: ref('t'),
        columns: ['id', 'Name'],
        filters: null,
        sort: [
          { column: 'Name', direction: 'desc' },
          { column: 'id', direction: 'asc' },
        ],
        limit: 50,
        offset: 100,
      }),
    ).toBe('SELECT "id", "Name" FROM "app"."t" ORDER BY "Name" DESC, "id" ASC LIMIT 50 OFFSET 100');
    expect(
      dialect.select({
        ref: ref('t'),
        columns: null,
        filters: group('and', []),
        sort: [],
        limit: 1,
        offset: 0,
      }),
    ).toBe('SELECT * FROM "app"."t" LIMIT 1 OFFSET 0');
  });

  it.each([
    [condition('a', 'eq', 'x'), `"a" = 'x'`],
    [condition('a', 'eq', null), `"a" IS NULL`],
    [condition('a', 'neq', 5), `"a" <> 5`],
    [condition('a', 'neq', null), `"a" IS NOT NULL`],
    [condition('a', 'lt', 1), `"a" < 1`],
    [condition('a', 'lte', 1), `"a" <= 1`],
    [condition('a', 'gt', 1), `"a" > 1`],
    [condition('a', 'gte', 1), `"a" >= 1`],
    [condition('a', 'contains', '50%_\\'), `"a"::text ILIKE E'%50\\\\%\\\\_\\\\\\\\%' ESCAPE E'\\\\'`],
    [condition('a', 'notContains', 'x'), `NOT ("a"::text ILIKE '%x%' ESCAPE E'\\\\')`],
    [condition('a', 'startsWith', 'x'), `"a"::text ILIKE 'x%' ESCAPE E'\\\\'`],
    [condition('a', 'endsWith', 'x'), `"a"::text ILIKE '%x' ESCAPE E'\\\\'`],
    [condition('a', 'isNull'), `"a" IS NULL`],
    [condition('a', 'isNotNull'), `"a" IS NOT NULL`],
    [condition('a', 'isEmpty'), `"a"::text = ''`],
    [condition('a', 'isNotEmpty'), `"a"::text <> ''`],
    [condition('a', 'in', [1, 2]), `"a" IN (1, 2)`],
    [condition('a', 'in', [1, null]), `("a" IN (1) OR "a" IS NULL)`],
    [condition('a', 'in', []), `FALSE`],
    [condition('a', 'notIn', [1, 2]), `"a" NOT IN (1, 2)`],
    [condition('a', 'notIn', []), `TRUE`],
    [condition('a', 'between', [1, 9]), `"a" BETWEEN 1 AND 9`],
    [condition('a', 'isTrue'), `"a" IS TRUE`],
    [condition('a', 'isFalse'), `"a" IS FALSE`],
    [condition(null, 'raw', null, { rawSql: 'a > 1 OR b' }), `(a > 1 OR b)`],
  ])('filters %#', async (item, sql) => {
    expect(await where(item)).toBe(sql);
  });

  it('escapes the LIKE escape character for legacy string settings', async () => {
    expect(await where(condition('a', 'contains', 'x'), legacy)).toBe(`"a"::text ILIKE '%x%' ESCAPE E'\\\\'`);
  });

  it('nests groups and skips disabled items', async () => {
    expect(
      await where(
        group('and', [
          group('or', [condition('a', 'eq', 1), condition('a', 'eq', 2)]),
          condition('b', 'gte', 3),
          { ...condition('c', 'eq', 'x'), enabled: false },
          group('or', [condition('d', 'eq', 1)], false),
          group('or', []),
        ]),
      ),
    ).toBe('("a" = 1 OR "a" = 2) AND "b" >= 3');
  });

  it('rejects malformed filters', async () => {
    await expect(where(condition(null, 'eq', 1))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(where(condition('a', 'between', [1]))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(where(condition('a', 'in', 1))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('counts', () => {
    expect(dialect.count({ ref: ref('t'), filters: group('and', [condition('a', 'gt', 1)]) })).toBe(
      'SELECT count(*) AS "count" FROM "app"."t" WHERE "a" > 1',
    );
    expect(dialect.count({ ref: ref('t'), filters: null })).toBe('SELECT count(*) AS "count" FROM "app"."t"');
  });
});

const columnDef = (name: string, ordinal: number, dataType = 'integer'): ColumnDef => ({
  name,
  ordinal,
  dataType,
  baseType: dataType,
  length: null,
  precision: null,
  scale: null,
  nullable: true,
  default: null,
  autoIncrement: false,
  identity: null,
  generated: null,
  comment: null,
  collation: null,
  enumValues: null,
  isPrimaryKey: name === 'id',
  foreignKey: null,
});

const structure = (columns: ColumnDef[], extra: Partial<TableStructure> = {}): TableStructure => ({
  ref: ref('t'),
  columns,
  primaryKey: ['id'],
  indexes: [],
  foreignKeys: [],
  referencedBy: [],
  checks: [],
  uniques: [],
  triggers: [],
  comment: null,
  info: {},
  definition: null,
  ...extra,
});

describe('rowChanges', () => {
  const s = structure([columnDef('name', 2, 'text'), columnDef('id', 1), columnDef('tags', 3, 'text[]')]);
  it('writes INSERT in column order, UPDATE and DELETE by key, with RETURNING *', () => {
    expect(
      dialect.rowChanges({
        ref: ref('t'),
        structure: s,
        keyColumns: ['id'],
        changes: [
          {
            op: 'insert',
            values: { tags: { $t: 'array', v: ['a'] }, name: "o'brien", id: { $default: true } },
          },
          { op: 'update', key: { id: 7 }, set: { name: null } },
          { op: 'delete', key: { id: 7 } },
          { op: 'insert', values: {} },
        ],
        returning: true,
      }),
    ).toEqual([
      `INSERT INTO "app"."t" ("id", "name", "tags") VALUES (DEFAULT, 'o''brien', '{"a"}'::text[]) RETURNING *`,
      `UPDATE "app"."t" SET "name" = NULL WHERE "id" = 7 RETURNING *`,
      `DELETE FROM "app"."t" WHERE "id" = 7`,
      `INSERT INTO "app"."t" DEFAULT VALUES RETURNING *`,
    ]);
  });

  it('leaves RETURNING out when not asked, matches NULL keys with IS NULL, and orders keys', () => {
    expect(
      dialect.rowChanges({
        ref: ref('t'),
        structure: s,
        keyColumns: ['name', 'id'],
        changes: [{ op: 'update', key: { id: 1, name: null }, set: { tags: null, name: 'x' } }],
        returning: false,
      }),
    ).toEqual([`UPDATE "app"."t" SET "name" = 'x', "tags" = NULL WHERE "name" IS NULL AND "id" = 1`]);
  });

  it('rejects unknown columns and missing keys', () => {
    const input = (changes: Parameters<typeof dialect.rowChanges>[0]['changes']) => () =>
      dialect.rowChanges({ ref: ref('t'), structure: s, keyColumns: ['id'], changes, returning: false });
    expect(codeOf(input([{ op: 'insert', values: { nope: 1 } }]))).toBe('INVALID_INPUT');
    expect(codeOf(input([{ op: 'delete', key: {} }]))).toBe('INVALID_INPUT');
    expect(codeOf(input([{ op: 'update', key: { id: 1 }, set: {} }]))).toBe('INVALID_INPUT');
  });
});

const definition = (
  name: string,
  dataType: string,
  extra: Partial<ColumnDefinition> = {},
): ColumnDefinition => ({
  name,
  dataType,
  nullable: true,
  default: { kind: 'none' },
  autoIncrement: false,
  comment: null,
  collation: null,
  ...extra,
});

describe('structure', () => {
  const table: TableDefinition = {
    database: 'db',
    schema: 'app',
    name: 'orders',
    columns: [
      definition('id', 'bigint', { nullable: false, autoIncrement: true }),
      definition('status', 'varchar(20)', { default: { kind: 'literal', value: 'new' }, collation: 'C' }),
      definition('created', 'timestamptz', {
        default: { kind: 'expression', sql: 'now()' },
        comment: 'When',
      }),
      definition('note', 'text', { default: { kind: 'null' } }),
    ],
    primaryKey: ['id'],
    indexes: [
      {
        name: null,
        columns: [{ name: 'status', order: 'desc' }, { expression: 'lower(note)' }],
        unique: false,
        where: 'note IS NOT NULL',
      },
    ],
    foreignKeys: [
      {
        name: 'orders_customer_fkey',
        columns: ['id'],
        referencedSchema: 'app',
        referencedTable: 'customers',
        referencedColumns: ['id'],
        onUpdate: 'noAction',
        onDelete: 'cascade',
      },
    ],
    checks: [{ name: null, expression: 'id > 0' }],
    uniques: [{ name: 'orders_status_key', columns: ['status'] }],
    comment: 'Orders',
    options: {},
  };

  it('creates a table with its constraints, indexes and comments', () => {
    expect(dialect.structure({ kind: 'createTable', table }, null)).toEqual({
      statements: [
        `CREATE TABLE "app"."orders" (
    "id" bigint GENERATED BY DEFAULT AS IDENTITY NOT NULL,
    "status" varchar(20) COLLATE "C" DEFAULT 'new',
    "created" timestamptz DEFAULT now(),
    "note" text DEFAULT NULL,
    PRIMARY KEY ("id"),
    CONSTRAINT "orders_status_key" UNIQUE ("status"),
    CHECK (id > 0),
    CONSTRAINT "orders_customer_fkey" FOREIGN KEY ("id") REFERENCES "app"."customers" ("id") ON UPDATE NO ACTION ON DELETE CASCADE
)`,
        `CREATE INDEX "orders_status_lower_idx" ON "app"."orders" ("status" DESC, (lower(note))) WHERE note IS NOT NULL`,
        `COMMENT ON TABLE "app"."orders" IS 'Orders'`,
        `COMMENT ON COLUMN "app"."orders"."created" IS 'When'`,
      ],
      warnings: [],
      transactional: true,
    });
  });

  const current = structure(
    [
      { ...columnDef('id', 1), nullable: false },
      { ...columnDef('name', 2, 'character varying(100)'), default: "'x'::character varying" },
    ],
    {
      indexes: [
        {
          name: 't_pkey',
          columns: [{ name: 'id', expression: null, order: 'asc' }],
          unique: true,
          primary: true,
          method: 'btree',
          where: null,
        },
      ],
    },
  );
  const alter = async (
    changes: Parameters<typeof dialect.structure>[0] extends infer O
      ? O extends { kind: 'alterTable'; changes: infer C }
        ? C
        : never
      : never,
  ) => dialect.structure({ kind: 'alterTable', ref: ref('t'), changes }, current);

  it('alters columns: only the differences, with USING for type changes', async () => {
    expect(
      (
        await alter([
          {
            kind: 'alterColumn',
            name: 'name',
            column: definition('label', 'text', {
              nullable: false,
              default: { kind: 'none' },
              comment: 'Label',
            }),
          },
        ])
      ).statements,
    ).toEqual([
      'ALTER TABLE "app"."t" ALTER COLUMN "name" TYPE text USING "name"::text',
      'ALTER TABLE "app"."t" ALTER COLUMN "name" SET NOT NULL',
      'ALTER TABLE "app"."t" ALTER COLUMN "name" DROP DEFAULT',
      `COMMENT ON COLUMN "app"."t"."name" IS 'Label'`,
      'ALTER TABLE "app"."t" RENAME COLUMN "name" TO "label"',
    ]);
    expect(
      (
        await alter([
          {
            kind: 'alterColumn',
            name: 'name',
            column: definition('name', 'character varying(100)', {
              default: { kind: 'expression', sql: "'x'::character varying" },
            }),
          },
        ])
      ).statements,
    ).toEqual([]);
  });

  it('adds, drops and renames columns, indexes, keys, checks, uniques and comments', async () => {
    const result = await alter([
      { kind: 'addColumn', column: definition('n', 'integer', { comment: 'N' }), after: 'id' },
      { kind: 'dropColumn', name: 'old' },
      { kind: 'renameColumn', name: 'a', newName: 'b' },
      { kind: 'addIndex', index: { name: 'i1', columns: [{ name: 'n' }], unique: true, method: 'btree' } },
      { kind: 'dropIndex', name: 'i0' },
      {
        kind: 'addForeignKey',
        foreignKey: {
          name: null,
          columns: ['n'],
          referencedSchema: null,
          referencedTable: 'u',
          referencedColumns: ['id'],
          onUpdate: 'restrict',
          onDelete: 'setNull',
        },
      },
      { kind: 'dropForeignKey', name: 'fk' },
      { kind: 'addCheck', name: 'c1', expression: 'n > 0' },
      { kind: 'dropCheck', name: 'c0' },
      { kind: 'addUnique', name: null, columns: ['n', 'name'] },
      { kind: 'dropUnique', name: 'u0' },
      { kind: 'setPrimaryKey', columns: ['id', 'n'] },
      { kind: 'setComment', comment: null },
    ]);
    expect(result.statements).toEqual([
      'ALTER TABLE "app"."t" ADD COLUMN "n" integer',
      `COMMENT ON COLUMN "app"."t"."n" IS 'N'`,
      'ALTER TABLE "app"."t" DROP COLUMN "old"',
      'ALTER TABLE "app"."t" RENAME COLUMN "a" TO "b"',
      'CREATE UNIQUE INDEX "i1" ON "app"."t" USING btree ("n")',
      'DROP INDEX "app"."i0"',
      'ALTER TABLE "app"."t" ADD FOREIGN KEY ("n") REFERENCES "u" ("id") ON UPDATE RESTRICT ON DELETE SET NULL',
      'ALTER TABLE "app"."t" DROP CONSTRAINT "fk"',
      'ALTER TABLE "app"."t" ADD CONSTRAINT "c1" CHECK (n > 0)',
      'ALTER TABLE "app"."t" DROP CONSTRAINT "c0"',
      'ALTER TABLE "app"."t" ADD UNIQUE ("n", "name")',
      'ALTER TABLE "app"."t" DROP CONSTRAINT "u0"',
      'ALTER TABLE "app"."t" DROP CONSTRAINT "t_pkey"',
      'ALTER TABLE "app"."t" ADD PRIMARY KEY ("id", "n")',
      'COMMENT ON TABLE "app"."t" IS NULL',
    ]);
    expect(result.transactional).toBe(true);
    expect(result.warnings).toHaveLength(1);
  });

  it('creates indexes concurrently outside a transaction, with a warning', async () => {
    const result = await alter([
      { kind: 'addIndex', index: { name: 'i', columns: [{ name: 'n' }], unique: false, concurrently: true } },
    ]);
    expect(result.statements).toEqual(['CREATE INDEX CONCURRENTLY "i" ON "app"."t" ("n")']);
    expect(result.transactional).toBe(false);
    expect(result.warnings).toHaveLength(1);
  });

  it('drops every kind of object, routines with their signatures', async () => {
    const drop = async (r: ObjectRef, cascade = false) =>
      dialect.structure({ kind: 'dropObject', ref: r, cascade }, null);
    expect((await drop(ref('t'), true)).statements).toEqual(['DROP TABLE "app"."t" CASCADE']);
    expect((await drop(ref('p', 'partition'))).statements).toEqual(['DROP TABLE "app"."p"']);
    expect((await drop(ref('v', 'view'))).statements).toEqual(['DROP VIEW "app"."v"']);
    expect((await drop(ref('m', 'materializedView'))).statements).toEqual([
      'DROP MATERIALIZED VIEW "app"."m"',
    ]);
    expect((await drop(ref('f', 'foreignTable'))).statements).toEqual(['DROP FOREIGN TABLE "app"."f"']);
    expect((await drop(ref('s', 'sequence'))).statements).toEqual(['DROP SEQUENCE "app"."s"']);
    expect((await drop(ref('i', 'index'))).statements).toEqual(['DROP INDEX "app"."i"']);
    expect((await drop({ ...ref('add', 'function'), signature: 'a integer, b integer' })).statements).toEqual(
      ['DROP FUNCTION "app"."add"(a integer, b integer)'],
    );
    expect((await drop({ ...ref('reset', 'procedure'), signature: '' })).statements).toEqual([
      'DROP PROCEDURE "app"."reset"()',
    ]);
    expect((await drop({ ...ref('trg', 'trigger'), signature: 'orders' })).statements).toEqual([
      'DROP TRIGGER "trg" ON "app"."orders"',
    ]);
    expect((await drop(ref('mood', 'type'))).statements).toEqual(['DROP TYPE "app"."mood"']);
    expect((await drop(ref('app', 'schema', null), true)).statements).toEqual(['DROP SCHEMA "app" CASCADE']);
    const database = await drop({ ...ref('shop', 'database', null), database: null });
    expect(database).toMatchObject({ statements: ['DROP DATABASE "shop"'], transactional: false });
    expect(database.warnings).toHaveLength(1);
    await expect(drop(ref('trg', 'trigger'))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(drop(ref('add', 'function'))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('truncates, renames and creates schemas and databases', async () => {
    expect(
      (
        await dialect.structure(
          { kind: 'truncateTable', ref: ref('t'), restartIdentity: true, cascade: true },
          null,
        )
      ).statements,
    ).toEqual(['TRUNCATE TABLE "app"."t" RESTART IDENTITY CASCADE']);
    expect(
      (await dialect.structure({ kind: 'renameObject', ref: ref('t'), newName: 'u' }, null)).statements,
    ).toEqual(['ALTER TABLE "app"."t" RENAME TO "u"']);
    expect(
      (
        await dialect.structure(
          { kind: 'renameObject', ref: { ...ref('add', 'function'), signature: 'integer' }, newName: 'plus' },
          null,
        )
      ).statements,
    ).toEqual(['ALTER FUNCTION "app"."add"(integer) RENAME TO "plus"']);
    expect(
      (await dialect.structure({ kind: 'createSchema', database: 'db', name: 'x' }, null)).statements,
    ).toEqual(['CREATE SCHEMA "x"']);
    const db = await dialect.structure(
      { kind: 'createDatabase', name: 'shop', options: { ENCODING: 'UTF8', TEMPLATE: 'template0' } },
      null,
    );
    expect(db).toMatchObject({
      statements: [`CREATE DATABASE "shop" WITH ENCODING = 'UTF8' TEMPLATE = 'template0'`],
      transactional: false,
    });
    expect(db.warnings).toHaveLength(1);
  });

  it('refuses statement separators in type text', () => {
    expect(
      codeOf(() =>
        dialect.structure(
          {
            kind: 'alterTable',
            ref: ref('t'),
            changes: [{ kind: 'addColumn', column: definition('x', 'int; DROP TABLE t') }],
          },
          null,
        ),
      ),
    ).toBe('INVALID_INPUT');
  });
});

describe('typeCatalog', () => {
  it('covers the common built-in types', () => {
    const names = dialect.typeCatalog().map((t) => t.name);
    for (const name of [
      'integer',
      'bigint',
      'numeric',
      'text',
      'varchar',
      'boolean',
      'timestamptz',
      'jsonb',
      'uuid',
      'bytea',
      'inet',
    ])
      expect(names).toContain(name);
    expect(dialect.typeCatalog().find((t) => t.name === 'numeric')).toMatchObject({
      category: 'numeric',
      params: 'precisionScale',
    });
  });
});

describe('kill (WP 5.10, feature killProcess)', () => {
  it('cancels a query or ends a session, with the pid as an integer', () => {
    expect(dialect.kill?.({ processId: '4101', mode: 'query' })).toBe('SELECT pg_cancel_backend(4101)');
    expect(dialect.kill?.({ processId: '4101', mode: 'connection' })).toBe(
      'SELECT pg_terminate_backend(4101)',
    );
    expect(legacy.kill?.({ processId: '2147483647', mode: 'query' })).toBe(
      'SELECT pg_cancel_backend(2147483647)',
    );
  });

  it.each(['4101; DROP TABLE x', "4101'", '-1', '0', '04101', '1.5', ' 4101', '2147483648', ''])(
    'refuses %j: a pid is a positive int4, written as digits',
    (processId) => {
      expect(codeOf(() => dialect.kill?.({ processId, mode: 'connection' }))).toBe('INVALID_INPUT');
    },
  );
});

describe('kill bound to the session it names (WP 5.10, review of #198)', () => {
  const start = '2026-10-22T10:00:00.123Z';

  it('ends the pid only while it is the session that started then, answering one row either way', () => {
    expect(dialect.kill?.({ processId: '4101', mode: 'connection', backendStartedAt: start })).toBe(
      "SELECT coalesce((SELECT pg_terminate_backend(a.pid) FROM pg_stat_activity a WHERE a.pid = 4101 AND date_trunc('milliseconds', a.backend_start) = '2026-10-22T10:00:00.123Z'::timestamptz), false)",
    );
    expect(dialect.kill?.({ processId: '4101', mode: 'query', backendStartedAt: start })).toContain(
      'pg_cancel_backend(a.pid)',
    );
  });

  it('kills by pid alone when the list had no start (another role, without pg_read_all_stats)', () => {
    for (const backendStartedAt of [null, undefined])
      expect(dialect.kill?.({ processId: '4101', mode: 'query', backendStartedAt })).toBe(
        'SELECT pg_cancel_backend(4101)',
      );
  });

  it.each(["2026-10-22T10:00:00.123Z'; DROP TABLE x; --", 'yesterday', '2026-10-22 10:00:00', ''])(
    'refuses a start that is not the time the list gave: %j',
    (backendStartedAt) => {
      expect(codeOf(() => dialect.kill?.({ processId: '4101', mode: 'connection', backendStartedAt }))).toBe(
        'INVALID_INPUT',
      );
    },
  );
});

describe('parameterStyle (WP 5.13)', () => {
  it('binds $1, $2, … placeholders', () => {
    expect(dialect.parameterStyle).toBe('dollarNumber');
  });
});
