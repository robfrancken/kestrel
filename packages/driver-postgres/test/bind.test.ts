import type { CellValue } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { bindValue, bindValues } from '../src/bind';

// Bound parameters (WP 5.13, PARAM-2): each CellValue as the value pg sends in Bind. The server parses it with the
// type it inferred for the placeholder, so the value is never read as SQL.

describe('bindValue', () => {
  it.each<[string, CellValue, unknown]>([
    ['null', null, null],
    ['a boolean', false, false],
    ['a number', 1.5, 1.5],
    ['a string', "it's'; DROP TABLE t; --", "it's'; DROP TABLE t; --"],
    ['a bigint', { $t: 'bigint', v: '9007199254740993' }, '9007199254740993'],
    ['a decimal', { $t: 'decimal', v: '1.10' }, '1.10'],
    ['a date', { $t: 'date', v: '2026-09-30' }, '2026-09-30'],
    ['a time', { $t: 'time', v: '13:45:00.123456' }, '13:45:00.123456'],
    ['a timestamp', { $t: 'timestamp', v: '2026-09-30 11:45:00+00', tz: true }, '2026-09-30 11:45:00+00'],
    ['an interval', { $t: 'interval', v: '1 day 02:00:00' }, '1 day 02:00:00'],
    ['json', { $t: 'json', v: '{"a": [1, 2]}' }, '{"a": [1, 2]}'],
    ['another type', { $t: 'other', v: '192.168.0.1/24', typeName: 'inet' }, '192.168.0.1/24'],
  ])('passes %s as its text or JS value', (_, value, bound) => {
    expect(bindValue(value)).toEqual(bound);
  });

  it('passes bytes as a Buffer', () => {
    expect(bindValue({ $t: 'bytes', base64: 'AP8Q' })).toEqual(Buffer.from([0x00, 0xff, 0x10]));
  });

  it('a full binary binds its bytes', () => {
    expect(bindValue({ $t: 'binary', size: 3, hex: '00ff10' })).toEqual(Buffer.from([0x00, 0xff, 0x10]));
  });

  it('maps an array element by element, nested arrays included', () => {
    const value: CellValue = {
      $t: 'array',
      v: [
        1,
        null,
        { $t: 'bigint', v: '9007199254740993' },
        { $t: 'array', v: ['a', { $t: 'bytes', base64: 'AQ==' }] },
      ],
    };
    expect(bindValue(value)).toEqual([1, null, '9007199254740993', ['a', Buffer.from([1])]]);
  });

  it.each<[string, CellValue]>([
    ['a large value', { $t: 'large', kind: 'text', size: 300_000, preview: 'abc' }],
    ['a cut binary', { $t: 'binary', size: 100, hex: '00ff' }],
    ['a binary that is not hexadecimal', { $t: 'binary', size: 2, hex: 'zzzz' }],
    [
      'an array holding a large value',
      { $t: 'array', v: [{ $t: 'large', kind: 'json', size: 9, preview: '' }] },
    ],
  ])('refuses large and a cut binary: %s', (_, value) => {
    expect(() => bindValue(value)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'unbindableValue' } }),
    );
  });
});

describe('bindValues', () => {
  it('maps each value in order', () => {
    expect(bindValues([1, 'x', null])).toEqual([1, 'x', null]);
  });

  it('gives undefined without values', () => {
    expect(bindValues(undefined)).toBeUndefined();
    expect(bindValues([])).toBeUndefined();
  });
});
