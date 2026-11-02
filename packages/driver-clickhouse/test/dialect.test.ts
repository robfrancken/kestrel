import type { ColumnDef, FilterCondition, FilterGroup, ObjectRef, TableStructure } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createClickhouseDialect } from '../src/dialect';

// Plan §2.13: ClickHouse's identifiers, literals, browsing queries, filters and row changes.

const dialect = createClickhouseDialect();
const ref: ObjectRef = { connectionId: '', database: 'db', schema: null, name: 't', kind: 'table' };

const condition = (
  column: string | null,
  operator: FilterCondition['operator'],
  value: FilterCondition['value'] = null,
): FilterCondition => ({
  type: 'condition',
  id: 'c',
  enabled: true,
  column,
  operator,
  value,
});
const where = (...items: FilterCondition[]): FilterGroup => ({
  type: 'group',
  id: 'g',
  enabled: true,
  op: 'and',
  items,
});
const select = (filters: FilterGroup | null, sort: { column: string; direction: 'asc' | 'desc' }[] = []) =>
  dialect.select({ ref, columns: ['a'], filters, sort, limit: 100, offset: 0 }) as string;

describe('createClickhouseDialect', () => {
  it('names the engine, its sql-tools dialect, formatter and placeholders', () => {
    expect(dialect).toMatchObject({
      engine: 'clickhouse',
      sqlToolsDialect: 'clickhouse',
      formatterLanguage: 'clickhouse',
      parameterStyle: 'questionMark',
    });
    expect(dialect.explain('SELECT 1')).toBe('EXPLAIN indexes = 1 SELECT 1');
  });

  it('quotes names with backticks, and always writes the database', () => {
    expect(dialect.quoteIdentifier('a`b\\c')).toBe('`a``b\\\\c`');
    expect(dialect.qualify(ref)).toBe('`db`.`t`');
    expect(dialect.qualify({ ...ref, database: null })).toBe('`t`');
  });

  it('writes literals as ClickHouse reads them', () => {
    expect(dialect.literal("a'b\\c")).toBe("'a\\'b\\\\c'");
    expect(dialect.literal('a\u0000b')).toBe("'a\\0b'");
    expect(dialect.literal(null)).toBe('NULL');
    expect(dialect.literal(42)).toBe('42');
    expect(dialect.literal(Number.NaN)).toBe('nan');
    expect(dialect.literal(-Infinity)).toBe('-inf');
    expect(dialect.literal(true)).toBe('true');
    expect(dialect.literal({ $t: 'decimal', v: '1.50' })).toBe("'1.50'");
    expect(dialect.literal({ $t: 'bigint', v: '18446744073709551615' })).toBe("'18446744073709551615'");
    expect(dialect.literal({ $t: 'date', v: '2026-10-28' })).toBe("'2026-10-28'");
    expect(dialect.literal({ $t: 'timestamp', v: '2026-10-28 18:04:56.123456789 +05:30', tz: true })).toBe(
      "parseDateTime64BestEffort('2026-10-28 18:04:56.123456789 +05:30', 9)",
    );
    // Review of #517, item 3: the scale is the value's own fraction digits, so 2262 to 2299 fit.
    expect(dialect.literal({ $t: 'timestamp', v: '2290-01-02 03:04:05.123', tz: false })).toBe(
      "parseDateTime64BestEffort('2290-01-02 03:04:05.123', 3)",
    );
    expect(dialect.literal({ $t: 'timestamp', v: '2290-01-02T03:04:05Z', tz: true })).toBe(
      "parseDateTime64BestEffort('2290-01-02T03:04:05Z', 0)",
    );
    expect(dialect.literal({ $t: 'bytes', base64: Buffer.from('deadbeef', 'hex').toString('base64') })).toBe(
      "unhex('deadbeef')",
    );
    expect(dialect.literal({ $t: 'array', v: [1, 'a', null] })).toBe("[1, 'a', NULL]");
    expect(dialect.literal({ $t: 'json', v: '{"a":1}' })).toBe('\'{"a":1}\'');
    expect(dialect.literal({ $default: true })).toBe('DEFAULT');
    expect(() => dialect.literal({ $t: 'binary', size: 100, hex: 'ab' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('pages without a sort in one storage order, and with one without SETTINGS', () => {
    expect(select(null)).toBe('SELECT `a` FROM `db`.`t` LIMIT 100 OFFSET 0 SETTINGS max_threads = 1');
    expect(select(null, [{ column: 'a', direction: 'desc' }])).toBe(
      'SELECT `a` FROM `db`.`t` ORDER BY `a` DESC LIMIT 100 OFFSET 0',
    );
    expect(dialect.select({ ref, columns: null, filters: null, sort: [], limit: 1, offset: 2 })).toBe(
      'SELECT * FROM `db`.`t` LIMIT 1 OFFSET 2 SETTINGS max_threads = 1',
    );
    expect(() =>
      dialect.select({ ref, columns: null, filters: null, sort: [], limit: -1, offset: 0 }),
    ).toThrow();
  });

  it('counts with count()', () => {
    expect(dialect.count({ ref, filters: where(condition('a', 'gte', 2)) })).toBe(
      'SELECT count() AS `count` FROM `db`.`t` WHERE `a` >= 2',
    );
  });

  it('escapes %, _ and \\ in text filters, compared without case', () => {
    expect(select(where(condition('a', 'contains', '50%_\\')))).toBe(
      "SELECT `a` FROM `db`.`t` WHERE toString(`a`) ILIKE '%50\\\\%\\\\_\\\\\\\\%' LIMIT 100 OFFSET 0 SETTINGS max_threads = 1",
    );
    expect(select(where(condition('a', 'startsWith', 'x')), [{ column: 'a', direction: 'asc' }])).toContain(
      "toString(`a`) ILIKE 'x%'",
    );
    expect(select(where(condition('a', 'endsWith', 'x')))).toContain("toString(`a`) ILIKE '%x'");
    expect(select(where(condition('a', 'notContains', 'x')))).toContain("NOT (toString(`a`) ILIKE '%x%')");
  });

  it('writes every other filter', () => {
    const sql = (c: FilterCondition) =>
      select(where(c)).replace(/^SELECT `a` FROM `db`.`t` WHERE | LIMIT.*$/g, '');
    expect(sql(condition('a', 'eq', 'x'))).toBe("`a` = 'x'");
    expect(sql(condition('a', 'eq', null))).toBe('`a` IS NULL');
    expect(sql(condition('a', 'neq', 1))).toBe('`a` <> 1');
    expect(sql(condition('a', 'lt', 1))).toBe('`a` < 1');
    expect(sql(condition('a', 'isNull'))).toBe('`a` IS NULL');
    expect(sql(condition('a', 'isNotNull'))).toBe('`a` IS NOT NULL');
    expect(sql(condition('a', 'isEmpty'))).toBe('empty(`a`)');
    expect(sql(condition('a', 'isNotEmpty'))).toBe('notEmpty(`a`)');
    expect(sql(condition('a', 'in', [1, 2]))).toBe('`a` IN (1, 2)');
    expect(sql(condition('a', 'notIn', [1, 2]))).toBe('(`a` NOT IN (1, 2) AND `a` IS NOT NULL)');
    expect(sql(condition('a', 'between', [1, 2]))).toBe('`a` BETWEEN 1 AND 2');
    expect(sql(condition('a', 'isTrue'))).toBe('`a` = true');
    expect(sql(condition('a', 'isFalse'))).toBe('`a` = false');
    expect(sql({ ...condition(null, 'raw'), rawSql: '`a` > 25' })).toBe('(`a` > 25)');
  });

  it('inserts rows, and refuses updates and deletes: ClickHouse runs them later, as mutations', () => {
    const structure = {
      ref,
      columns: [{ name: 'id' }, { name: 'name' }] as ColumnDef[],
      primaryKey: ['id'],
    } as unknown as TableStructure;
    expect(
      dialect.rowChanges({
        ref,
        structure,
        keyColumns: ['id'],
        changes: [
          { op: 'insert', values: { id: 1, name: "o'b" } },
          { op: 'insert', values: { name: { $default: true }, id: 2 } },
        ],
        returning: true,
      }),
    ).toEqual([
      "INSERT INTO `db`.`t` (`id`, `name`) VALUES (1, 'o\\'b')",
      'INSERT INTO `db`.`t` (`id`, `name`) VALUES (2, DEFAULT)',
    ]);
    for (const change of [
      { op: 'update', key: { id: 1 }, set: { name: 'x' } },
      { op: 'delete', key: { id: 1 } },
    ] as const)
      expect(() =>
        dialect.rowChanges({ ref, structure, keyColumns: ['id'], changes: [change], returning: false }),
      ).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }));
  });

  it('lists ClickHouse’s types for the type picker', () => {
    const names = dialect.typeCatalog().map((t) => t.name);
    for (const name of [
      'Int32',
      'UInt64',
      'Float64',
      'Decimal',
      'String',
      'FixedString',
      'DateTime64',
      'Date32',
      'UUID',
      'Bool',
      'Nullable',
      'LowCardinality',
      'Array',
    ])
      expect(names).toContain(name);
  });
});
