import type { CellValue, FilterCondition, ObjectRef } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createSqlserverDialect } from '../src/dialect';

// WP 5.3 plan §2.9 and Review Focus 4: identifiers, literals in the forms every DATEFORMAT and LANGUAGE reads alike,
// and browsing queries.

const dialect = createSqlserverDialect();
const ref: ObjectRef = { connectionId: '', database: null, schema: 'dbo', name: 'orders', kind: 'table' };
const condition = (
  operator: FilterCondition['operator'],
  value: FilterCondition['value'],
): FilterCondition => ({
  type: 'condition',
  id: 'c',
  enabled: true,
  column: 'name',
  operator,
  value,
});
const where = (...items: FilterCondition[]) =>
  dialect.count({ ref, filters: { type: 'group', id: 'g', enabled: true, op: 'and', items } });

describe('the T-SQL dialect', () => {
  it('names itself', () => {
    expect(dialect).toMatchObject({
      engine: 'sqlserver',
      sqlToolsDialect: 'sqlserver',
      formatterLanguage: 'transactsql',
      parameterStyle: 'questionMark',
    });
    expect(dialect.explain('SELECT 1')).toBe('EXPLAIN SELECT 1');
  });

  it('brackets every identifier, and names another database in three parts', () => {
    expect(dialect.quoteIdentifier('a]b')).toBe('[a]]b]');
    expect(dialect.qualify(ref)).toBe('[dbo].[orders]');
    expect(dialect.qualify({ ...ref, database: 'sh]op' })).toBe('[sh]]op].[dbo].[orders]');
    expect(dialect.qualify({ ...ref, database: 'shop', schema: null })).toBe('[shop]..[orders]');
  });

  it('writes literals that read the same under any session settings', () => {
    expect(dialect.literal("it's")).toBe("N'it''s'");
    expect(dialect.literal('表\0x')).toBe("N'表\0x'");
    expect(dialect.literal(true)).toBe('1');
    expect(dialect.literal(false)).toBe('0');
    expect(dialect.literal(-1.5)).toBe('-1.5');
    expect(dialect.literal({ $t: 'bigint', v: '-9223372036854775808' })).toBe('-9223372036854775808');
    expect(dialect.literal({ $t: 'decimal', v: '-1.500000000000000000' })).toBe('-1.500000000000000000');
    expect(dialect.literal({ $t: 'date', v: '2026-10-28' })).toBe("'20261028'");
    expect(dialect.literal({ $t: 'timestamp', v: '2026-10-28 12:34:56.1234567', tz: false })).toBe(
      "'2026-10-28T12:34:56.1234567'",
    );
    expect(dialect.literal({ $t: 'timestamp', v: '2026-10-28 12:34:56.1234567 +10:00', tz: true })).toBe(
      "'2026-10-28T12:34:56.1234567+10:00'",
    );
    expect(dialect.literal({ $t: 'time', v: '23:59:59.9999999' })).toBe("'23:59:59.9999999'");
    expect(dialect.literal({ $t: 'bytes', base64: '3q2+7w==' })).toBe('0xdeadbeef');
    expect(dialect.literal({ $t: 'binary', size: 2, hex: 'BEEF' })).toBe('0xbeef');
    expect(dialect.literal({ $t: 'other', v: '<a/>', typeName: 'xml' })).toBe("N'<a/>'");
    expect(dialect.literal({ $default: true })).toBe('DEFAULT');
  });

  it('refuses values SQL Server has no literal for', () => {
    for (const value of [
      Number.NaN,
      { $t: 'interval', v: '1 day' },
      { $t: 'array', v: [1] },
      { $t: 'binary', size: 100, hex: 'ab' },
      { $t: 'decimal', v: '1; DROP TABLE t' },
    ] as CellValue[])
      expect(() => dialect.literal(value), JSON.stringify(value)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
  });

  it('pages with OFFSET … FETCH, ordered by nothing in particular without a sort', () => {
    const base = { ref, columns: null, filters: null, limit: 100, offset: 0 };
    expect(dialect.select({ ...base, sort: [] })).toBe(
      'SELECT * FROM [dbo].[orders] ORDER BY (SELECT NULL) OFFSET 0 ROWS FETCH NEXT 100 ROWS ONLY',
    );
    expect(
      dialect.select({
        ...base,
        columns: ['id', 'n]ame'],
        sort: [{ column: 'id', direction: 'desc' }],
        offset: 200,
      }),
    ).toBe(
      'SELECT [id], [n]]ame] FROM [dbo].[orders] ORDER BY [id] DESC OFFSET 200 ROWS FETCH NEXT 100 ROWS ONLY',
    );
    // FETCH takes no 0.
    expect(dialect.select({ ...base, sort: [], limit: 0 })).toBe('SELECT TOP (0) * FROM [dbo].[orders]');
    expect(dialect.count({ ref, filters: null })).toBe('SELECT COUNT_BIG(*) AS [count] FROM [dbo].[orders]');
  });

  it('matches text without regard to case, with %, _, [ and \\ escaped', () => {
    expect(where(condition('contains', '50%_[x]\\'))).toBe(
      "SELECT COUNT_BIG(*) AS [count] FROM [dbo].[orders] WHERE LOWER([name]) LIKE LOWER(N'%50\\%\\_\\[x]\\\\%') ESCAPE N'\\'",
    );
    expect(where(condition('startsWith', 'a'), condition('isEmpty', null))).toContain(
      "LOWER([name]) LIKE LOWER(N'a%') ESCAPE N'\\' AND [name] = N''",
    );
  });

  it('writes booleans and empty lists without TRUE or FALSE', () => {
    expect(where(condition('isTrue', null))).toMatch(/WHERE \[name\] = 1$/);
    expect(where(condition('isFalse', null))).toMatch(/WHERE \[name\] = 0$/);
    expect(where(condition('in', []))).toMatch(/WHERE 1 = 0$/);
    expect(where(condition('notIn', []))).toMatch(/WHERE 1 = 1$/);
    expect(where(condition('in', [1, null]))).toMatch(/WHERE \(\[name\] IN \(1\) OR \[name\] IS NULL\)$/);
  });

  it('offers the built-in types', () => {
    const names = dialect.typeCatalog().map((type) => type.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'int',
        'bigint',
        'decimal',
        'nvarchar',
        'datetime2',
        'datetimeoffset',
        'uniqueidentifier',
        'bit',
      ]),
    );
  });
});
