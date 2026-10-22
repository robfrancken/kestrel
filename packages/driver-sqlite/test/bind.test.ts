import type { CellValue } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { bindValue, bindValues } from '../src/bind';

// Bound parameters (WP 5.13, PARAM-2): each CellValue as the value better-sqlite3 binds. Integers bind as INTEGER,
// as `literal()` writes them; the rest as REAL, TEXT, BLOB or NULL.

describe('bindValue', () => {
  it.each<[string, CellValue, unknown]>([
    ['null', null, null],
    ['true', true, 1n],
    ['false', false, 0n],
    ['an integer', 42, 42n],
    ['a real', 1.5, 1.5],
    ['infinity', Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
    ['a string', "it's'; DROP TABLE t; --", "it's'; DROP TABLE t; --"],
    ['a bigint', { $t: 'bigint', v: '-9223372036854775808' }, -9223372036854775808n],
    ['a bigint past 64 bits', { $t: 'bigint', v: '99999999999999999999' }, '99999999999999999999'],
    ['a decimal', { $t: 'decimal', v: '1.10' }, '1.10'],
    ['a date', { $t: 'date', v: '2026-09-30' }, '2026-09-30'],
    ['a timestamp', { $t: 'timestamp', v: '2026-09-30 13:45:00', tz: false }, '2026-09-30 13:45:00'],
    ['json', { $t: 'json', v: '{"a":1}' }, '{"a":1}'],
    ['another type', { $t: 'other', v: 'x', typeName: 'POINT' }, 'x'],
  ])('binds %s', (_, value, bound) => {
    expect(bindValue(value)).toEqual(bound);
  });

  it('binds bytes and a full binary as their bytes', () => {
    expect(bindValue({ $t: 'bytes', base64: 'AP8Q' })).toEqual(Buffer.from([0x00, 0xff, 0x10]));
    expect(bindValue({ $t: 'binary', size: 2, hex: '00ff' })).toEqual(Buffer.from([0x00, 0xff]));
  });

  it.each<[string, CellValue]>([
    ['an array', { $t: 'array', v: [1, 2] }],
    ['a large value', { $t: 'large', kind: 'text', size: 300_000, preview: 'abc' }],
    ['a cut binary', { $t: 'binary', size: 100, hex: '00ff' }],
    ['NaN', Number.NaN],
  ])('refuses %s as unbindable', (_, value) => {
    expect(() => bindValue(value)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'unbindableValue' } }),
    );
  });
});

describe('bindValues', () => {
  it('maps each value in order, and none to an empty list', () => {
    expect(bindValues([1, 'x', null])).toEqual([1n, 'x', null]);
    expect(bindValues(undefined)).toEqual([]);
  });
});
