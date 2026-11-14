import type { CellValue } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { bindParams, escapeParam } from '../src/bind';

// Plan §2.8: each `?` becomes `{p<n>:<Type>}` and its value the URL parameter `param_p<n>`, in ClickHouse's escaped
// text form.

const one = (value: Parameters<typeof bindParams>[1][number]) => bindParams('SELECT ?', [value]);

describe('bindParams', () => {
  it('types each kind of value', () => {
    const cases: [Parameters<typeof bindParams>[1][number], string, string][] = [
      [null, 'Nullable(String)', '\\N'],
      [true, 'Bool', 'true'],
      [42, 'Int64', '42'],
      [1.5, 'Float64', '1.5'],
      [Number.NaN, 'Float64', 'nan'],
      [-Infinity, 'Float64', '-inf'],
      [{ $t: 'bigint', v: '18446744073709551615' }, 'Int128', '18446744073709551615'],
      [{ $t: 'bigint', v: `${2n ** 200n}` }, 'Int256', `${2n ** 200n}`],
      [{ $t: 'bigint', v: `${2n ** 255n}` }, 'UInt256', `${2n ** 255n}`],
      [{ $t: 'decimal', v: '-1.50' }, 'Decimal(76, 2)', '-1.50'],
      ["it's\tx\\", 'String', "it\\'s\\tx\\\\"],
      [{ $t: 'json', v: '{"a":1}' }, 'String', '{"a":1}'],
      [{ $t: 'other', v: 'POINT(1 2)', typeName: 'Point' }, 'String', 'POINT(1 2)'],
      [{ $t: 'date', v: '2026-10-28' }, 'Date32', '2026-10-28'],
      [{ $t: 'time', v: '12:00:00' }, 'String', '12:00:00'],
      [
        { $t: 'timestamp', v: '2026-10-28 18:04:56.123456789 +05:30', tz: true },
        "DateTime64(9, 'UTC')",
        '2026-10-28 12:34:56.123456789',
      ],
      // Review of #517, item 3: the value's own fraction digits are the scale, so 2262 to 2299 fit.
      [
        { $t: 'timestamp', v: '2026-10-28T12:34:56', tz: false },
        "DateTime64(0, 'UTC')",
        '2026-10-28 12:34:56',
      ],
      [
        { $t: 'timestamp', v: '2290-01-02 03:04:05.123456', tz: false },
        "DateTime64(6, 'UTC')",
        '2290-01-02 03:04:05.123456',
      ],
      [
        { $t: 'bytes', base64: Buffer.from([0x41, 0x00, 0xff, 0x5c, 0x27]).toString('base64') },
        'String',
        'A\\x00\\xff\\x5c\\x27',
      ],
      [{ $t: 'array', v: [1, null, 3] }, 'Array(Nullable(Int64))', '[1,NULL,3]'],
      [{ $t: 'array', v: ["a'b", 'c'] }, 'Array(String)', "[\\'a\\\\\\'b\\',\\'c\\']"],
      [{ $t: 'array', v: [1, 2.5] }, 'Array(Float64)', '[1,2.5]'],
      [{ $t: 'array', v: [{ $t: 'array', v: [1] }] }, 'Array(Array(Int64))', '[[1]]'],
      [{ $t: 'array', v: [] }, 'Array(String)', '[]'],
    ];
    for (const [value, type, text] of cases) {
      expect(one(value), JSON.stringify(value)).toEqual({ sql: `SELECT {p1:${type}}`, params: { p1: text } });
    }
  });

  it('refuses what it can’t bind exactly', () => {
    const refused: CellValue[] = [
      { $t: 'decimal', v: '1'.repeat(77) },
      { $t: 'decimal', v: '1e5' },
      { $t: 'bigint', v: `${2n ** 256n}` },
      { $t: 'timestamp', v: 'yesterday', tz: false },
      { $t: 'array', v: [1, 'a'] },
      { $t: 'binary', size: 100, hex: 'ab' },
    ];
    for (const value of refused)
      expect(() => one(value), JSON.stringify(value)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
  });

  it('replaces only placeholders: not the ternary, a string, or a substitution', () => {
    expect(bindParams("SELECT a ? b : c, '?', {x:String}, ? FROM t WHERE y = ?", [1, 'z'])).toEqual({
      sql: "SELECT a ? b : c, '?', {x:String}, {p1:Int64} FROM t WHERE y = {p2:String}",
      params: { p1: '1', p2: 'z' },
    });
    expect(bindParams('SELECT 1', [])).toEqual({ sql: 'SELECT 1', params: {} });
  });

  it('refuses a count that doesn’t match the placeholders', () => {
    expect(() => bindParams('SELECT ?, ?', [1])).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    expect(() => bindParams('SELECT 1', [1])).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });

  it('escapes text as ClickHouse’s escaped format reads it', () => {
    expect(escapeParam("a\nb\r\0'\\")).toBe("a\\nb\\r\\0\\'\\\\");
  });
});
