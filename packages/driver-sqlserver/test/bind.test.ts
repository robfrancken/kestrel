import type { CellValue } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { bindParams } from '../src/bind';

// WP 5.3 plan §2.7: the core's `?` placeholders as sp_executesql parameters, each value with its tedious type.

const one = (value: CellValue) => bindParams('SELECT ?', [value]).params[0];

describe('bindParams', () => {
  it('names the placeholders in order', () => {
    expect(bindParams('SELECT ?, ? FROM t WHERE a = ?', [1, 'x', null])).toEqual({
      sql: 'SELECT @__p1, @__p2 FROM t WHERE a = @__p3',
      params: [
        { name: '__p1', type: 'Int', value: 1 },
        { name: '__p2', type: 'NVarChar', value: 'x' },
        { name: '__p3', type: 'NVarChar', value: null },
      ],
    });
  });

  it('leaves a ? inside a string, a quoted name or a comment alone', () => {
    expect(bindParams("SELECT N'?', [?], ? -- ?\n/* ? */", [1]).sql).toBe(
      "SELECT N'?', [?], @__p1 -- ?\n/* ? */",
    );
  });

  it('binds each value with its type', () => {
    expect(one(true)).toEqual({ name: '__p1', type: 'Bit', value: true });
    expect(one(-2147483648)).toMatchObject({ type: 'Int', value: -2147483648 });
    expect(one(2147483648)).toMatchObject({ type: 'BigInt', value: 2147483648 });
    expect(one(1.5)).toMatchObject({ type: 'Float', value: 1.5 });
    expect(one({ $t: 'bigint', v: '-9223372036854775808' })).toMatchObject({
      type: 'BigInt',
      value: '-9223372036854775808',
    });
    // tedious's Decimal would round-trip through a number; the server converts the text exactly.
    expect(one({ $t: 'decimal', v: '-12345678901234567890.123456789012345678' })).toMatchObject({
      type: 'NVarChar',
      value: '-12345678901234567890.123456789012345678',
    });
    expect(one({ $t: 'json', v: '{"a":1}' })).toMatchObject({ type: 'NVarChar', value: '{"a":1}' });
    expect(one({ $t: 'other', v: '<a/>', typeName: 'xml' })).toMatchObject({
      type: 'NVarChar',
      value: '<a/>',
    });
    expect(one({ $t: 'time', v: '12:34:56.1234567' })).toMatchObject({
      type: 'NVarChar',
      value: '12:34:56.1234567',
    });
    expect(one({ $t: 'bytes', base64: '3q2+7w==' })).toEqual({
      name: '__p1',
      type: 'VarBinary',
      value: Buffer.from('deadbeef', 'hex'),
    });
  });

  it('writes dates and timestamps in the forms every DATEFORMAT and LANGUAGE reads alike', () => {
    expect(one({ $t: 'date', v: '2026-10-28' })).toMatchObject({ type: 'NVarChar', value: '20261028' });
    expect(one({ $t: 'timestamp', v: '2026-10-28 12:34:56.5', tz: false })).toMatchObject({
      value: '2026-10-28T12:34:56.5',
    });
    expect(one({ $t: 'timestamp', v: '2026-10-28 12:34:56.1234567 +10:00', tz: true })).toMatchObject({
      value: '2026-10-28T12:34:56.1234567+10:00',
    });
    expect(one({ $t: 'timestamp', v: '2026-10-28 12:34:56+02', tz: true })).toMatchObject({
      value: '2026-10-28T12:34:56+02:00',
    });
  });

  it('refuses values it has no type for, and a count that differs', () => {
    for (const value of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      { $t: 'interval', v: '1 day' },
      { $t: 'array', v: [1] },
      { $t: 'binary', size: 100, hex: 'ab' },
      { $t: 'large', kind: 'text', size: 1e6, preview: 'x' },
    ] as CellValue[])
      expect(() => one(value), JSON.stringify(value)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
    expect(() => bindParams('SELECT ?, ?', [1])).toThrow(
      expect.objectContaining({
        code: 'INVALID_INPUT',
        message: 'The statement has 2 parameters, and 1 value was given',
      }),
    );
  });
});
