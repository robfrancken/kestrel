import type { CellValue } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { bindValue, bindValues } from '../src/bind';

// Bound parameters (WP 5.13, PARAM-2): each CellValue as the value mysql2 sends in COM_STMT_EXECUTE. Integers bind
// as BigInt, so mysql2 sends an integer where the server asks for one (MySQL 8.0.22+ refuses a double for LIMIT ?).

describe('bindValue', () => {
  it.each<[string, CellValue, unknown]>([
    ['null', null, null],
    ['a boolean', true, true],
    ['an integer', 5, 5n],
    ['a negative integer', -128, -128n],
    ['a fraction', 1.5, 1.5],
    ['a string', "it's'; DROP TABLE t; --", "it's'; DROP TABLE t; --"],
    ['a bigint', { $t: 'bigint', v: '18446744073709551615' }, 18446744073709551615n],
    ['a decimal', { $t: 'decimal', v: '-1234.50' }, '-1234.50'],
    ['a date', { $t: 'date', v: '2026-09-30' }, '2026-09-30'],
    ['a time', { $t: 'time', v: '-838:59:59' }, '-838:59:59'],
    [
      'a timestamp',
      { $t: 'timestamp', v: '2026-09-30 13:45:00.123456', tz: false },
      '2026-09-30 13:45:00.123456',
    ],
    ['json, as text', { $t: 'json', v: '{"a": [1, "x", null]}' }, '{"a": [1, "x", null]}'],
    ['another type', { $t: 'other', v: 'x', typeName: 'INET6' }, 'x'],
  ])('binds %s', (_, value, bound) => {
    expect(bindValue(value)).toEqual(bound);
  });

  it('binds bytes, a full binary and a GEOMETRY as their bytes', () => {
    expect(bindValue({ $t: 'bytes', base64: '3q2+7w==' })).toEqual(Buffer.from([0xde, 0xad, 0xbe, 0xef]));
    expect(bindValue({ $t: 'binary', size: 2, hex: 'ff00' })).toEqual(Buffer.from([0xff, 0x00]));
    expect(bindValue({ $t: 'other', v: '0000000001', typeName: 'GEOMETRY' })).toEqual(
      Buffer.from([0, 0, 0, 0, 1]),
    );
  });

  it.each<[string, CellValue]>([
    ['an array', { $t: 'array', v: [1, 2] }],
    ['a large value', { $t: 'large', kind: 'binary', size: 300_000, preview: '' }],
    ['a cut binary', { $t: 'binary', size: 100, hex: '00ff' }],
    ['NaN', Number.NaN],
    ['infinity', Number.POSITIVE_INFINITY],
  ])('refuses %s as unbindable', (_, value) => {
    expect(() => bindValue(value)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'unbindableValue' } }),
    );
  });
});

describe('bindValues', () => {
  it('maps each value in order; none gives undefined', () => {
    expect(bindValues([1, 'x', null])).toEqual([1n, 'x', null]);
    expect(bindValues(undefined)).toBeUndefined();
    expect(bindValues([])).toBeUndefined();
  });
});
