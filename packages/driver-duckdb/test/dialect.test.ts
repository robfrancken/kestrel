import type {
  CellValue,
  ColumnDef,
  EditValue,
  FilterCondition,
  ObjectRef,
  TableStructure,
} from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDuckdbDialect } from '../src/dialect';
import { connectDuckdb, type DuckdbSession } from '../src/session';
import { params, run } from './support';

// WP 5.4 plan §2.9: DuckDB's dialect. Strings are checked as text, and every literal also round-trips through a real
// in-memory session, since DuckDB, not a test's expectation, decides what a literal means.

const dialect = createDuckdbDialect();
const signal = new AbortController().signal;
let session: DuckdbSession;
beforeAll(async () => {
  session = await connectDuckdb(params(), signal);
});
afterAll(() => session.close());

const ref: ObjectRef = {
  connectionId: 'c',
  database: 'memory',
  schema: 'main',
  name: 'people',
  kind: 'table',
};

const column = (name: string, dataType: string, ordinal = 1): ColumnDef => ({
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
  isPrimaryKey: false,
  foreignKey: null,
});

/** What DuckDB gives back for `SELECT <literal>`, cast to `type` when given. */
async function selected(value: EditValue, type?: string): Promise<CellValue> {
  const text = dialect.literal(value, type === undefined ? undefined : column('c', type));
  const { rows } = await run(session, `SELECT ${text} AS v`);
  return rows[0]?.[0] ?? null;
}

describe('names', () => {
  it('quotes every identifier, doubling quotes, and qualifies with the schema only', () => {
    expect(dialect.quoteIdentifier('a"b')).toBe('"a""b"');
    expect(dialect.quoteIdentifier('plain')).toBe('"plain"');
    expect(dialect.qualify(ref)).toBe('"main"."people"');
    expect(dialect.qualify({ ...ref, schema: null })).toBe('"people"');
    expect(() => dialect.quoteIdentifier('a\0b')).toThrow();
  });

  it('describes itself', () => {
    expect(dialect).toMatchObject({
      engine: 'duckdb',
      sqlToolsDialect: 'duckdb',
      formatterLanguage: 'duckdb',
      parameterStyle: 'dollarNumber',
    });
    expect(dialect.explain('SELECT 1')).toBe('EXPLAIN SELECT 1');
  });
});

describe('literal', () => {
  it('writes each value kind', () => {
    const cases: [EditValue, string][] = [
      [null, 'NULL'],
      [true, 'TRUE'],
      [false, 'FALSE'],
      [42, '42'],
      [-1.5, '-1.5'],
      [Number.NaN, "'NaN'::DOUBLE"],
      [Number.POSITIVE_INFINITY, "'Infinity'::DOUBLE"],
      ["o'brien", "'o''brien'"],
      ['back\\slash', "'back\\slash'"],
      [{ $default: true }, 'DEFAULT'],
      [
        { $t: 'bigint', v: '170141183460469231731687303715884105727' },
        '170141183460469231731687303715884105727',
      ],
      [{ $t: 'decimal', v: '-12.3400' }, '-12.3400'],
      [{ $t: 'date', v: '2026-09-30' }, "DATE '2026-09-30'"],
      [{ $t: 'time', v: '13:45:00.5' }, "TIME '13:45:00.5'"],
      [{ $t: 'time', v: '13:45:00+02' }, "TIMETZ '13:45:00+02'"],
      [{ $t: 'timestamp', v: '2026-09-30 13:45:00.123', tz: false }, "TIMESTAMP '2026-09-30 13:45:00.123'"],
      [{ $t: 'timestamp', v: '2026-09-30 13:45:00+00', tz: true }, "TIMESTAMPTZ '2026-09-30 13:45:00+00'"],
      [
        { $t: 'interval', v: '1 year 2 months 3 days 04:05:06.789' },
        "INTERVAL '1 year 2 months 3 days 04:05:06.789'",
      ],
      [{ $t: 'json', v: '{"a":1}' }, `'{"a":1}'::JSON`],
      [{ $t: 'bytes', base64: '3q2+7wA=' }, "from_hex('deadbeef00')"],
      [{ $t: 'binary', size: 2, hex: 'BEEF' }, "from_hex('beef')"],
      [{ $t: 'array', v: [1, null, 'x'] }, "[1, NULL, 'x']"],
      [{ $t: 'other', v: '01:02', typeName: 'X' }, "'01:02'"],
    ];
    for (const [value, sql] of cases) expect(dialect.literal(value), JSON.stringify(value)).toBe(sql);
  });

  it('casts JSON to a nested column type, and a typed value to its column type', () => {
    expect(dialect.literal({ $t: 'json', v: '[1,2]' }, column('l', 'INTEGER[]'))).toBe(
      `CAST('[1,2]'::JSON AS INTEGER[])`,
    );
    expect(dialect.literal({ $t: 'json', v: '{}' }, column('j', 'JSON'))).toBe(`'{}'::JSON`);
    expect(dialect.literal({ $t: 'time', v: '13:45:00+02' }, column('t', 'TIME WITH TIME ZONE'))).toBe(
      "CAST('13:45:00+02' AS TIME WITH TIME ZONE)",
    );
  });

  it('refuses what it cannot write back', () => {
    expect(() => dialect.literal({ $t: 'large', kind: 'text', size: 300_000, preview: 'x' })).toThrow();
    expect(() => dialect.literal({ $t: 'binary', size: 100, hex: 'BEEF' })).toThrow();
    expect(() => dialect.literal({ $t: 'bigint', v: '1; DROP TABLE t' })).toThrow();
    expect(() => dialect.literal('nul\0')).toThrow();
    expect(() =>
      dialect.literal({ $t: 'json', v: '{}' }, column('s', 'STRUCT(a INTEGER); DROP TABLE t')),
    ).toThrow();
    expect(() => dialect.literal({ $t: 'date', v: '2026-01-01' }, column('d', 'DATE /* x */'))).toThrow();
  });

  it('round-trips strings DuckDB reads literally', async () => {
    for (const text of ["'", "''", '\\', '\\n', "a'b\\c", '🦄 日本語 émoji', 'x'.repeat(1024 * 1024)])
      expect(await selected(text)).toBe(text);
  });

  it('round-trips typed and nested values', async () => {
    expect(await selected({ $t: 'date', v: '2026-09-30' })).toEqual({ $t: 'date', v: '2026-09-30' });
    expect(await selected({ $t: 'interval', v: '1 year 2 months 3 days 04:05:06.789' })).toEqual({
      $t: 'interval',
      v: '1 year 2 months 3 days 04:05:06.789',
    });
    expect(await selected({ $t: 'bytes', base64: '3q2+7wA=' })).toEqual({ $t: 'bytes', base64: '3q2+7wA=' });
    expect(await selected({ $t: 'json', v: '[1,2]' }, 'INTEGER[]')).toEqual({ $t: 'json', v: '[1,2]' });
    expect(await selected({ $t: 'json', v: '{"a":1,"b":"z"}' }, 'STRUCT(a INTEGER, b VARCHAR)')).toEqual({
      $t: 'json',
      v: '{"a":1,"b":"z"}',
    });
    expect(await selected({ $t: 'json', v: '{"k":1}' }, 'MAP(VARCHAR, INTEGER)')).toEqual({
      $t: 'json',
      v: '{"k":1}',
    });
    expect(await selected({ $t: 'array', v: [1, 2] })).toEqual({ $t: 'json', v: '[1,2]' });
  });
});

describe('select and count', () => {
  const condition = (
    operator: FilterCondition['operator'],
    value: FilterCondition['value'],
  ): FilterCondition => ({
    type: 'condition',
    id: '1',
    enabled: true,
    column: 'name',
    operator,
    value,
  });
  const where = async (c: FilterCondition) =>
    dialect.count({ ref, filters: { type: 'group', id: 'g', enabled: true, op: 'and', items: [c] } });

  it('pages with LIMIT and OFFSET, and sorts by quoted names', () => {
    expect(
      dialect.select({
        ref,
        columns: ['id', 'na"me'],
        filters: null,
        sort: [{ column: 'id', direction: 'desc' }],
        limit: 100,
        offset: 200,
      }),
    ).toBe('SELECT "id", "na""me" FROM "main"."people" ORDER BY "id" DESC LIMIT 100 OFFSET 200');
    expect(dialect.count({ ref, filters: null })).toBe('SELECT count(*) AS "count" FROM "main"."people"');
  });

  it('filters, escaping LIKE patterns', async () => {
    expect(await where(condition('contains', '5%_\\'))).toBe(
      `SELECT count(*) AS "count" FROM "main"."people" WHERE "name"::VARCHAR ILIKE '%5\\%\\_\\\\%' ESCAPE '\\'`,
    );
    expect(await where(condition('eq', null))).toContain('"name" IS NULL');
    expect(await where(condition('in', ['a', null]))).toContain(`("name" IN ('a') OR "name" IS NULL)`);
    expect(await where(condition('between', [1, 2]))).toContain('"name" BETWEEN 1 AND 2');
    expect(await where(condition('isEmpty', null))).toContain(`"name"::VARCHAR = ''`);
  });

  it('runs a contains filter that matches the escaped characters literally', async () => {
    await run(session, 'CREATE TABLE people (id INTEGER, name VARCHAR)');
    await run(session, "INSERT INTO people VALUES (1, '5%_\\'), (2, '5ab'), (3, NULL)");
    const { rows } = await run(session, await where(condition('contains', '5%_\\')));
    expect(rows).toEqual([[1]]);
  });
});

describe('rowChanges', () => {
  const structure = {
    columns: [column('id', 'INTEGER', 1), column('name', 'VARCHAR', 2)],
  } as unknown as TableStructure;

  it('writes INSERT, UPDATE and DELETE keyed on the key columns, with RETURNING when asked', () => {
    const changes = [
      { op: 'insert' as const, values: { name: "o'b", id: 7 } },
      { op: 'update' as const, key: { id: 7 }, set: { name: null } },
      { op: 'delete' as const, key: { id: 7 } },
    ];
    expect(dialect.rowChanges({ ref, structure, keyColumns: ['id'], changes, returning: true })).toEqual([
      `INSERT INTO "main"."people" ("id", "name") VALUES (7, 'o''b') RETURNING *`,
      'UPDATE "main"."people" SET "name" = NULL WHERE "id" = 7 RETURNING *',
      'DELETE FROM "main"."people" WHERE "id" = 7',
    ]);
    expect(
      dialect.rowChanges({
        ref,
        structure,
        keyColumns: ['id'],
        changes: changes.slice(0, 1),
        returning: false,
      }),
    ).toEqual([`INSERT INTO "main"."people" ("id", "name") VALUES (7, 'o''b')`]);
  });
});

describe('typeCatalog', () => {
  it('lists DuckDB types, nested ones as templates, without sharing its objects', () => {
    const names = dialect.typeCatalog().map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(['INTEGER', 'HUGEINT', 'VARCHAR', 'TIMESTAMPTZ', 'INTEGER[]']),
    );
    expect(names.some((n) => n.startsWith('STRUCT('))).toBe(true);
    expect(names.some((n) => n.startsWith('MAP('))).toBe(true);
    dialect.typeCatalog()[0]!.name = 'changed';
    expect(dialect.typeCatalog()[0]!.name).not.toBe('changed');
  });
});
