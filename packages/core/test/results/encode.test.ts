import type { CellValue } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  decodeCell,
  decodeRow,
  encodeCell,
  encodeRow,
  filterText,
  sortKey,
} from '../../src/runtime/results/encode';

// Values survive the spill exactly (spec 02 §2.5), and sort keys order them as their kinds demand.

const EVERY_KIND: CellValue[] = [
  null,
  true,
  false,
  0,
  -0,
  42,
  -3.5,
  1e300,
  Number.MAX_SAFE_INTEGER,
  Infinity,
  -Infinity,
  NaN,
  '',
  'plain text',
  'quotes " and \\ and \n newlines and emoji 🦊 and \u0000',
  '{"$n":"Infinity"}',
  { $t: 'bigint', v: '-9223372036854775808' },
  { $t: 'decimal', v: '12345678901234567890.000000000000000001' },
  { $t: 'date', v: '2026-09-30' },
  { $t: 'time', v: '13:45:00.123456+02' },
  { $t: 'timestamp', v: '2026-09-30 13:45:00.123456+02', tz: true },
  { $t: 'timestamp', v: '2026-09-30 13:45:00', tz: false },
  { $t: 'interval', v: '1 year 2 mons' },
  { $t: 'json', v: '{"a": [1, 2.50, "x"], "$n": 1}' },
  { $t: 'binary', size: 3, hex: 'cafe00' },
  { $t: 'bytes', base64: Buffer.from([0, 1, 2, 255]).toString('base64') },
  { $t: 'array', v: [1, null, 'a', { $t: 'array', v: [{ $t: 'decimal', v: '1.10' }] }, NaN] },
  { $t: 'large', kind: 'text', size: 300_000, preview: 'abc' },
  { $t: 'other', v: 'POINT(1 2)', typeName: 'geometry' },
];

describe('encode and decode', () => {
  it.each(EVERY_KIND.map((v) => [typeof v === 'number' ? String(v) : JSON.stringify(v), v]))(
    'round-trips %s',
    (_, value) => {
      expect(decodeCell(encodeCell(value))).toEqual(value);
    },
  );

  it('round-trips -0 and NaN exactly', () => {
    expect(Object.is(decodeCell(encodeCell(-0)), -0)).toBe(true);
    expect(Number.isNaN(decodeCell(encodeCell(NaN)))).toBe(true);
  });

  it('round-trips a whole row of every kind', () => {
    expect(decodeRow(encodeRow(EVERY_KIND))).toEqual(EVERY_KIND);
  });
});

/** Orders values by their keys the way SQLite's BINARY collation does (UTF-8 bytes); null keys first. */
function sortByKey(values: CellValue[]): CellValue[] {
  return [...values].sort((a, b) => {
    const ka = sortKey(a);
    const kb = sortKey(b);
    if (ka === null || kb === null) return ka === kb ? 0 : ka === null ? -1 : 1;
    return Buffer.compare(Buffer.from(ka), Buffer.from(kb));
  });
}

describe('sort keys', () => {
  it('order numbers, bigints and decimals numerically, with nulls first', () => {
    const ordered: CellValue[] = [
      null,
      -Infinity,
      -1e20,
      { $t: 'bigint', v: '-9223372036854775808' },
      { $t: 'decimal', v: '-10.5' },
      -10,
      { $t: 'decimal', v: '-1.23' },
      -1.2,
      -0.001,
      0,
      { $t: 'decimal', v: '0.000001' },
      0.5,
      1,
      { $t: 'decimal', v: '1.5' },
      2,
      9,
      10,
      { $t: 'bigint', v: '9007199254740993' },
      { $t: 'bigint', v: '9223372036854775807' },
      { $t: 'decimal', v: '1e30' },
      Infinity,
    ];
    expect(sortByKey([...ordered].reverse())).toEqual(ordered);
  });

  it('treats equal numbers of different kinds as equal', () => {
    expect(sortKey(1)).toBe(sortKey({ $t: 'decimal', v: '1.000' }));
    expect(sortKey(100)).toBe(sortKey({ $t: 'bigint', v: '100' }));
    expect(sortKey(0)).toBe(sortKey(-0));
    expect(sortKey(true)).toBe(sortKey(1));
  });

  it('orders timestamps chronologically, honouring time zone offsets', () => {
    const ordered: CellValue[] = [
      { $t: 'timestamp', v: '2026-09-30 13:00:00+02', tz: true }, // 11:00 UTC
      { $t: 'timestamp', v: '2026-09-30 12:30:00+00', tz: true },
      { $t: 'timestamp', v: '2026-09-30T08:00:00.5-04:00', tz: true }, // 12:00:00.5 UTC
      { $t: 'timestamp', v: '2026-09-30 12:59:59.999999Z', tz: true },
    ];
    const sorted = sortByKey([...ordered].reverse());
    expect(sorted.map((v) => (v as { v: string }).v)).toEqual([
      '2026-09-30 13:00:00+02',
      '2026-09-30T08:00:00.5-04:00',
      '2026-09-30 12:30:00+00',
      '2026-09-30 12:59:59.999999Z',
    ]);
    const local: CellValue[] = [
      { $t: 'timestamp', v: '2025-12-31 23:59:59', tz: false },
      { $t: 'timestamp', v: '2026-01-01 00:00:00', tz: false },
      { $t: 'date', v: '2026-01-02' },
    ];
    expect(sortByKey([...local].reverse())).toEqual(local);
  });

  it('orders text by code point', () => {
    const ordered = ['', 'A', 'B', 'a', 'b', 'é', '￿', '🦊'];
    expect(sortByKey([...ordered].reverse())).toEqual(ordered);
  });

  it('puts numbers before text, as SQLite does', () => {
    expect(sortByKey(['10', 9, 'a', 2])).toEqual([2, 9, '10', 'a']);
  });
});

describe('filter text', () => {
  it('joins the lower-cased text of every cell, keeping cells apart', () => {
    const text = filterText([
      1,
      'HeLLo',
      null,
      { $t: 'decimal', v: '2.50' },
      { $t: 'json', v: '{"K":1}' },
      true,
    ]);
    expect(text).toContain('hello');
    expect(text).toContain('2.50');
    expect(text).toContain('{"k":1}');
    expect(text).toContain('true');
    expect(text).not.toContain('1hello');
  });
});
