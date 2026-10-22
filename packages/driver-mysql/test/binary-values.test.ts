import type { Field } from 'mysql2';
import { describe, expect, it } from 'vitest';

import { binaryCellAsText, binaryTypeCast, type BinaryCell, type BinaryField } from '../src/binary-values';
import { toCellValue } from '../src/values';

// Rows of a prepared statement (WP 5.13, PARAM-2) come in the binary protocol. binaryTypeCast and binaryCellAsText
// turn each value back into the bytes the text protocol would have sent, so toCellValue maps both paths alike.

const T = {
  LONG: 3,
  FLOAT: 4,
  DOUBLE: 5,
  TIMESTAMP: 7,
  LONGLONG: 8,
  TIME: 11,
  DATETIME: 12,
  YEAR: 13,
} as const;
/** MySQL's `decimals` for a FLOAT or DOUBLE without a fixed scale (NOT_FIXED_DEC). */
const NOT_FIXED = 31;

const field = (columnType: number, decimals = 0): BinaryField => ({
  columnType,
  characterSet: 63,
  flags: 0,
  columnLength: 0,
  decimals,
});
const text = (value: BinaryCell, f: BinaryField) => binaryCellAsText(value, f)?.toString('latin1');

describe('binaryTypeCast', () => {
  const cast = (type: Field['type']) => {
    const bytes = Buffer.from('raw');
    const result: unknown = binaryTypeCast(
      { type, buffer: () => bytes } as unknown as Field,
      () => 'decoded',
    );
    return result === bytes ? 'buffer' : result;
  };

  it.each<Field['type']>(['TINY', 'LONG', 'LONGLONG', 'YEAR', 'FLOAT', 'DOUBLE', 'DATE', 'DATETIME', 'TIME'])(
    'lets mysql2 decode %s, which the binary protocol packs',
    (type) => {
      expect(cast(type)).toBe('decoded');
    },
  );

  it.each<Field['type']>(['VAR_STRING', 'BLOB', 'NEWDECIMAL', 'JSON', 'GEOMETRY', 'VECTOR', 'BIT', 'ENUM'])(
    'reads %s as the raw bytes the text protocol sends',
    (type) => {
      expect(cast(type)).toBe('buffer');
    },
  );
});

describe('binaryCellAsText', () => {
  it('keeps null and Buffers as they are', () => {
    const bytes = Buffer.from([0xff, 0x00]);
    expect(binaryCellAsText(null, field(253))).toBeNull();
    expect(binaryCellAsText(bytes, field(253))).toBe(bytes);
  });

  it('writes integers and BIGINT strings as their digits', () => {
    expect(text(-2147483648, field(T.LONG))).toBe('-2147483648');
    expect(text('18446744073709551615', field(T.LONGLONG))).toBe('18446744073709551615');
  });

  it('pads YEAR to four digits', () => {
    expect(text(2026, field(T.YEAR))).toBe('2026');
    expect(text(0, field(T.YEAR))).toBe('0000');
  });

  it("writes a FLOAT with the text protocol's six significant digits", () => {
    expect(text(Math.fround(1.5), field(T.FLOAT, NOT_FIXED))).toBe('1.5');
    expect(text(Math.fround(1.1), field(T.FLOAT, NOT_FIXED))).toBe('1.1');
    expect(text(Math.fround(1.2345678), field(T.FLOAT, NOT_FIXED))).toBe('1.23457');
    expect(text(Math.fround(123456789), field(T.FLOAT, NOT_FIXED))).toBe('123457000');
  });

  it('writes a DOUBLE in full, and a fixed-scale FLOAT or DOUBLE with its scale', () => {
    expect(text(Math.PI, field(T.DOUBLE, NOT_FIXED))).toBe('3.141592653589793');
    expect(text(1.5, field(T.DOUBLE, 4))).toBe('1.5000');
    expect(text(Math.fround(3.1416), field(T.FLOAT, 4))).toBe('3.1416');
  });

  it('gives fractional seconds as many digits as the column has', () => {
    expect(text('2026-09-30 13:45:00.123456', field(T.DATETIME, 6))).toBe('2026-09-30 13:45:00.123456');
    expect(text('2026-01-02 03:04:05', field(T.DATETIME, 3))).toBe('2026-01-02 03:04:05.000');
    expect(text('2026-01-02 03:04:05', field(T.TIMESTAMP, 2))).toBe('2026-01-02 03:04:05.00');
    expect(text('12:34:56.1', field(T.TIME, 3))).toBe('12:34:56.100');
    expect(text('-838:59:59', field(T.TIME))).toBe('-838:59:59');
    expect(text('0000-00-00 00:00:00', field(T.DATETIME))).toBe('0000-00-00 00:00:00');
  });

  it('maps through toCellValue as the text path does', () => {
    const f = field(T.DATETIME, 3);
    expect(toCellValue(binaryCellAsText('2026-01-02 03:04:05', f), f)).toEqual({
      $t: 'timestamp',
      v: '2026-01-02 03:04:05.000',
      tz: false,
    });
    const float = field(T.FLOAT, NOT_FIXED);
    expect(toCellValue(binaryCellAsText(Math.fround(1.2345678), float), float)).toBe(1.23457);
  });
});
