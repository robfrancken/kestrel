import { describe, expect, it } from 'vitest';

import { cellKind, toCellValue, typeNameOf, type FieldInfo } from '../src/values';

// WP 1.2 item 4: the value-mapping table. Field metadata as MySQL 8.0 and MariaDB 11.8 report it (column type,
// charset, flags, length); the raw bytes are what the text protocol sends.

const T = {
  TINY: 1,
  SHORT: 2,
  LONG: 3,
  FLOAT: 4,
  DOUBLE: 5,
  NULL: 6,
  TIMESTAMP: 7,
  LONGLONG: 8,
  INT24: 9,
  DATE: 10,
  TIME: 11,
  DATETIME: 12,
  YEAR: 13,
  VARCHAR: 15,
  BIT: 16,
  JSON: 245,
  NEWDECIMAL: 246,
  BLOB: 252,
  VAR_STRING: 253,
  STRING: 254,
  GEOMETRY: 255,
} as const;
const UNSIGNED = 32;
const BINARY_FLAG = 128;
const ENUM_FLAG = 256;
const SET_FLAG = 2048;
const BINARY = 63;
const UTF8MB4 = 224;

const field = (columnType: number, extra: Partial<FieldInfo> = {}): FieldInfo => ({
  columnType,
  characterSet: BINARY,
  flags: 0,
  columnLength: 11,
  encoding: 'binary',
  ...extra,
});
const text = (columnType: number, extra: Partial<FieldInfo> = {}) =>
  field(columnType, { characterSet: UTF8MB4, encoding: 'utf8', ...extra });
const raw = (value: string) => Buffer.from(value, 'utf8');

describe('toCellValue', () => {
  it('returns null for NULL', () => {
    expect(toCellValue(null, field(T.LONG))).toBeNull();
  });

  it('reads TINYINT(1) as a number, not a boolean', () => {
    expect(toCellValue(raw('1'), field(T.TINY, { columnLength: 1 }))).toBe(1);
  });

  it.each([T.TINY, T.SHORT, T.INT24, T.LONG])('reads integer type %i as a number', (type) => {
    expect(toCellValue(raw('-42'), field(type))).toBe(-42);
  });

  it('reads INT UNSIGNED max as a number', () => {
    expect(toCellValue(raw('4294967295'), field(T.LONG, { flags: UNSIGNED }))).toBe(4294967295);
  });

  it('reads BIGINT inside the safe range as a number', () => {
    expect(toCellValue(raw('9007199254740991'), field(T.LONGLONG))).toBe(9007199254740991);
    expect(toCellValue(raw('-9007199254740991'), field(T.LONGLONG))).toBe(-9007199254740991);
  });

  it('tags BIGINT outside the safe range as bigint, exactly', () => {
    expect(toCellValue(raw('9007199254740992'), field(T.LONGLONG))).toEqual({
      $t: 'bigint',
      v: '9007199254740992',
    });
    expect(toCellValue(raw('-9223372036854775808'), field(T.LONGLONG))).toEqual({
      $t: 'bigint',
      v: '-9223372036854775808',
    });
    expect(toCellValue(raw('18446744073709551615'), field(T.LONGLONG, { flags: UNSIGNED }))).toEqual({
      $t: 'bigint',
      v: '18446744073709551615',
    });
  });

  it('tags DECIMAL as decimal text, exactly as returned', () => {
    const v = '12345678901234567890123456789012345.123456789012345678901234567890';
    expect(toCellValue(raw(v), field(T.NEWDECIMAL))).toEqual({ $t: 'decimal', v });
  });

  it('reads FLOAT and DOUBLE as numbers', () => {
    expect(toCellValue(raw('3.14'), field(T.FLOAT))).toBe(3.14);
    expect(toCellValue(raw('-1.7976931348623157e308'), field(T.DOUBLE))).toBe(-1.7976931348623157e308);
  });

  it('tags dates and times exactly as returned, zero dates included', () => {
    expect(toCellValue(raw('2026-09-30'), field(T.DATE))).toEqual({ $t: 'date', v: '2026-09-30' });
    expect(toCellValue(raw('0000-00-00'), field(T.DATE))).toEqual({ $t: 'date', v: '0000-00-00' });
    expect(toCellValue(raw('-838:59:59.000'), field(T.TIME))).toEqual({ $t: 'time', v: '-838:59:59.000' });
    expect(toCellValue(raw('2026-09-30 13:45:00.123456'), field(T.DATETIME))).toEqual({
      $t: 'timestamp',
      v: '2026-09-30 13:45:00.123456',
      tz: false,
    });
    expect(toCellValue(raw('0000-00-00 00:00:00'), field(T.TIMESTAMP))).toEqual({
      $t: 'timestamp',
      v: '0000-00-00 00:00:00',
      tz: false,
    });
    expect(toCellValue(raw('2026'), field(T.YEAR))).toEqual({ $t: 'date', v: '2026' });
  });

  it('tags MySQL JSON (charset 63) as raw JSON text', () => {
    expect(toCellValue(raw('{"a": "ü"}'), field(T.JSON))).toEqual({ $t: 'json', v: '{"a": "ü"}' });
  });

  it("tags MariaDB JSON (LONGTEXT with extended format 'json') as JSON", () => {
    expect(toCellValue(raw('{"a":1}'), text(T.BLOB, { extendedFormat: 'json' }))).toEqual({
      $t: 'json',
      v: '{"a":1}',
    });
  });

  it('reads BIT(1) as a boolean and BIT(8) as bytes', () => {
    expect(toCellValue(Buffer.from([1]), field(T.BIT, { columnLength: 1, flags: UNSIGNED }))).toBe(true);
    expect(toCellValue(Buffer.from([0]), field(T.BIT, { columnLength: 1, flags: UNSIGNED }))).toBe(false);
    expect(toCellValue(Buffer.from([0xaa]), field(T.BIT, { columnLength: 8, flags: UNSIGNED }))).toEqual({
      $t: 'bytes',
      base64: 'qg==',
    });
  });

  it('reads BLOB, BINARY and VARBINARY (charset 63) as bytes and TEXT as text', () => {
    expect(toCellValue(Buffer.from([0, 255]), field(T.BLOB, { flags: 144 }))).toEqual({
      $t: 'bytes',
      base64: 'AP8=',
    });
    expect(toCellValue(raw('abc'), field(T.STRING, { flags: BINARY_FLAG }))).toEqual({
      $t: 'bytes',
      base64: 'YWJj',
    });
    expect(toCellValue(raw('ab'), field(T.VAR_STRING, { flags: BINARY_FLAG }))).toEqual({
      $t: 'bytes',
      base64: 'YWI=',
    });
    expect(toCellValue(raw('héllo 🦄'), text(T.BLOB, { flags: 16 }))).toBe('héllo 🦄');
  });

  // The core's result store keeps every byte for results.cell and exports, and shows the grid a preview (spec 02 §7.3).
  describe.each([
    ['BLOB', field(T.BLOB, { flags: 144 })],
    ['VARBINARY', field(T.VAR_STRING, { flags: BINARY_FLAG })],
    ['BINARY', field(T.STRING, { flags: BINARY_FLAG })],
  ])('%s', (_name, info) => {
    it.each([0, 64, 65, 10 * 1024])('keeps every byte of a %i-byte value', (size) => {
      const bytes = Buffer.from(Array.from({ length: size }, (_, i) => (i * 7 + 3) % 256));
      const value = toCellValue(bytes, info);
      expect(value).toEqual({ $t: 'bytes', base64: bytes.toString('base64') });
      expect(Buffer.from((value as { base64: string }).base64, 'base64').equals(bytes)).toBe(true);
    });

    it('keeps NULL', () => {
      expect(toCellValue(null, info)).toBeNull();
    });
  });

  it('decodes text in the connection character set', () => {
    expect(
      toCellValue(
        Buffer.from([0x63, 0x61, 0x66, 0xe9]),
        text(T.VAR_STRING, { characterSet: 8, encoding: 'latin1' }),
      ),
    ).toBe('café');
  });

  it('reads ENUM and SET as strings', () => {
    expect(toCellValue(raw('x'), text(T.STRING, { flags: ENUM_FLAG }))).toBe('x');
    expect(toCellValue(raw('p,q'), text(T.STRING, { flags: SET_FLAG }))).toBe('p,q');
  });

  it('tags GEOMETRY as other, in hex', () => {
    expect(toCellValue(Buffer.from([0, 0, 0, 0, 1, 1]), field(T.GEOMETRY))).toEqual({
      $t: 'other',
      v: '000000000101',
      typeName: 'GEOMETRY',
    });
  });
});

describe('cellKind', () => {
  it.each([
    ['TINYINT(1)', field(T.TINY, { columnLength: 1 }), 'number'],
    ['INT', field(T.LONG), 'number'],
    ['BIGINT', field(T.LONGLONG), 'bigint'],
    ['DECIMAL', field(T.NEWDECIMAL), 'decimal'],
    ['DOUBLE', field(T.DOUBLE), 'number'],
    ['DATE', field(T.DATE), 'date'],
    ['YEAR', field(T.YEAR), 'date'],
    ['TIME', field(T.TIME), 'time'],
    ['DATETIME', field(T.DATETIME), 'timestamp'],
    ['TIMESTAMP', field(T.TIMESTAMP), 'timestamp'],
    ['JSON', field(T.JSON), 'json'],
    ['MariaDB JSON', text(T.BLOB, { extendedFormat: 'json' }), 'json'],
    ['BIT(1)', field(T.BIT, { columnLength: 1 }), 'boolean'],
    ['BIT(8)', field(T.BIT, { columnLength: 8 }), 'binary'],
    ['BLOB', field(T.BLOB), 'binary'],
    ['TEXT', text(T.BLOB), 'text'],
    ['VARCHAR', text(T.VAR_STRING), 'text'],
    ['ENUM', text(T.STRING, { flags: ENUM_FLAG }), 'enum'],
    ['SET', text(T.STRING, { flags: SET_FLAG }), 'enum'],
    ['GEOMETRY', field(T.GEOMETRY), 'other'],
    ['NULL', field(T.NULL), 'other'],
  ])('%s → %s', (_name, f, kind) => {
    expect(cellKind(f)).toBe(kind);
  });
});

describe('typeNameOf', () => {
  it.each([
    [field(T.LONG), 'INT'],
    [field(T.LONG, { flags: UNSIGNED }), 'INT UNSIGNED'],
    [field(T.LONGLONG, { flags: UNSIGNED }), 'BIGINT UNSIGNED'],
    [field(T.BLOB), 'BLOB'],
    [text(T.BLOB), 'TEXT'],
    [text(T.VAR_STRING), 'VARCHAR'],
    [field(T.VAR_STRING), 'VARBINARY'],
    [text(T.STRING), 'CHAR'],
    [field(T.STRING), 'BINARY'],
    [text(T.STRING, { flags: ENUM_FLAG }), 'ENUM'],
    [text(T.STRING, { flags: SET_FLAG }), 'SET'],
    [field(T.JSON), 'JSON'],
    [text(T.BLOB, { extendedFormat: 'json' }), 'JSON'],
    [field(T.NEWDECIMAL), 'DECIMAL'],
    [field(T.GEOMETRY), 'GEOMETRY'],
    [text(T.BLOB, { extendedTypeName: 'uuid' }), 'UUID'],
  ])('%o → %s', (f, name) => {
    expect(typeNameOf(f)).toBe(name);
  });
});
