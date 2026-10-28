import { describe, expect, it } from 'vitest';

import { cellOf, columnMetaOf } from '../src/values';
import { column } from './support';

// WP 5.3 plan §2.6: tedious's values, with the patch's exact numerics and offsets, as CellValues.

/** A Date as tedious makes one: the UTC instant, its 100 ns ticks below the millisecond, and a datetimeoffset's offset. */
function moment(iso: string, ticks = 0, offsetMinutes?: number): Date {
  const date = new Date(iso);
  Object.defineProperty(date, 'nanosecondsDelta', { value: ticks / 1e7, enumerable: false });
  if (offsetMinutes !== undefined)
    Object.defineProperty(date, 'offsetMinutes', { value: offsetMinutes, enumerable: false });
  return date;
}

describe('columnMetaOf', () => {
  it('writes the declared type with its length, precision or scale', () => {
    const typeName = (name: string, more = {}) => columnMetaOf(column('c', name, more)).typeName;
    expect(typeName('IntN', { dataLength: 1 })).toBe('tinyint');
    expect(typeName('IntN', { dataLength: 8 })).toBe('bigint');
    expect(typeName('DecimalN', { precision: 38, scale: 18 })).toBe('decimal(38,18)');
    expect(typeName('NumericN', { precision: 5, scale: 2 })).toBe('numeric(5,2)');
    expect(typeName('MoneyN', { dataLength: 4 })).toBe('smallmoney');
    expect(typeName('FloatN', { dataLength: 4 })).toBe('real');
    expect(typeName('DateTimeN', { dataLength: 4 })).toBe('smalldatetime');
    expect(typeName('DateTime2', { scale: 7 })).toBe('datetime2(7)');
    expect(typeName('DateTimeOffset', { scale: 3 })).toBe('datetimeoffset(3)');
    expect(typeName('NVarChar', { dataLength: 510 })).toBe('nvarchar(255)');
    expect(typeName('NVarChar', { dataLength: 65535 })).toBe('nvarchar(max)');
    expect(typeName('VarChar', { dataLength: 10 })).toBe('varchar(10)');
    expect(typeName('VarBinary', { dataLength: 65535 })).toBe('varbinary(max)');
    expect(typeName('Binary', { dataLength: 8, userType: 80 })).toBe('rowversion');
    expect(typeName('UDT', { udtInfo: { typeName: 'geography' } })).toBe('geography');
    expect(typeName('Variant')).toBe('sql_variant');
  });

  it('reads nullability from the column flags', () => {
    expect(columnMetaOf(column('a', 'IntN', { dataLength: 4, flags: 0x01 }))).toEqual({
      name: 'a',
      typeName: 'int',
      kind: 'number',
      nullable: true,
      source: null,
    });
    expect(columnMetaOf(column('a', 'Int', { flags: 0 })).nullable).toBe(false);
  });

  it("refuses a type tedious doesn't know, rather than show a wrong value", () => {
    expect(() => columnMetaOf(column('v', 'Vector'))).toThrow(
      expect.objectContaining({
        code: 'QUERY_ERROR',
        hint: "This column's type isn't supported yet: CAST it to nvarchar(max) to read it.",
      }),
    );
  });
});

describe('cellOf', () => {
  it('keeps numbers, bigints, booleans and exact decimals', () => {
    expect(cellOf(255, column('c', 'TinyInt'))).toBe(255);
    expect(cellOf('9007199254740991', column('c', 'BigInt'))).toBe(9007199254740991);
    expect(cellOf('-9223372036854775808', column('c', 'IntN', { dataLength: 8 }))).toEqual({
      $t: 'bigint',
      v: '-9223372036854775808',
    });
    expect(cellOf(true, column('c', 'BitN'))).toBe(true);
    expect(cellOf(-1.7976931348623157e308, column('c', 'Float'))).toBe(-1.7976931348623157e308);
    expect(
      cellOf('-12345678901234567890.123456789012345678', column('c', 'DecimalN', { scale: 18 })),
    ).toEqual({
      $t: 'decimal',
      v: '-12345678901234567890.123456789012345678',
    });
    expect(cellOf('922337203685477.5807', column('c', 'MoneyN', { dataLength: 8 }))).toEqual({
      $t: 'decimal',
      v: '922337203685477.5807',
    });
    expect(cellOf(null, column('c', 'DecimalN'))).toBeNull();
  });

  it('writes dates and times at their own precision, never shifted', () => {
    expect(cellOf(moment('0001-01-01T00:00:00Z'), column('c', 'Date'))).toEqual({
      $t: 'date',
      v: '0001-01-01',
    });
    expect(cellOf(moment('1970-01-01T23:59:59.999Z', 9999), column('c', 'Time', { scale: 7 }))).toEqual({
      $t: 'time',
      v: '23:59:59.9999999',
    });
    expect(cellOf(moment('1970-01-01T12:34:56.123Z'), column('c', 'Time', { scale: 3 }))).toEqual({
      $t: 'time',
      v: '12:34:56.123',
    });
    expect(cellOf(moment('1970-01-01T12:34:56Z'), column('c', 'Time', { scale: 0 }))).toEqual({
      $t: 'time',
      v: '12:34:56',
    });
    expect(cellOf(moment('2026-10-28T12:34:56.997Z'), column('c', 'DateTime'))).toEqual({
      $t: 'timestamp',
      v: '2026-10-28 12:34:56.997',
      tz: false,
    });
    expect(cellOf(moment('2026-10-28T12:35:00Z'), column('c', 'DateTimeN', { dataLength: 4 }))).toEqual({
      $t: 'timestamp',
      v: '2026-10-28 12:35:00',
      tz: false,
    });
    expect(cellOf(moment('9999-12-31T23:59:59.999Z', 9999), column('c', 'DateTime2', { scale: 7 }))).toEqual({
      $t: 'timestamp',
      v: '9999-12-31 23:59:59.9999999',
      tz: false,
    });
  });

  it("writes a datetimeoffset's wall time at its own offset", () => {
    const offset = column('c', 'DateTimeOffset', { scale: 7 });
    expect(cellOf(moment('2026-10-28T02:34:56.123Z', 4567, 600), offset)).toEqual({
      $t: 'timestamp',
      v: '2026-10-28 12:34:56.1234567 +10:00',
      tz: true,
    });
    expect(cellOf(moment('0001-01-01T05:30:00Z', 0, -330), offset)).toEqual({
      $t: 'timestamp',
      v: '0001-01-01 00:00:00.0000000 -05:30',
      tz: true,
    });
  });

  it('keeps text, ids, bytes, xml and variants', () => {
    expect(cellOf('café 🦅 漢字', column('c', 'NVarChar'))).toBe('café 🦅 漢字');
    expect(cellOf('6F9619FF-8B86-D011-B42D-00C04FC964FF', column('c', 'UniqueIdentifier'))).toBe(
      '6F9619FF-8B86-D011-B42D-00C04FC964FF',
    );
    expect(cellOf(Buffer.from('deadbeef', 'hex'), column('c', 'VarBinary'))).toEqual({
      $t: 'bytes',
      base64: '3q2+7w==',
    });
    expect(cellOf(Buffer.from([1, 2]), column('c', 'UDT', { udtInfo: { typeName: 'geography' } }))).toEqual({
      $t: 'bytes',
      base64: 'AQI=',
    });
    expect(cellOf('<a b="1"/>', column('c', 'Xml'))).toEqual({
      $t: 'other',
      v: '<a b="1"/>',
      typeName: 'xml',
    });
    const variant = column('c', 'Variant');
    expect(cellOf(42, variant)).toEqual({ $t: 'other', v: '42', typeName: 'sql_variant' });
    expect(cellOf(Buffer.from([0xab]), variant)).toEqual({ $t: 'other', v: '0xAB', typeName: 'sql_variant' });
    expect(cellOf(moment('2026-10-28T12:34:56.5Z'), variant)).toEqual({
      $t: 'other',
      v: '2026-10-28 12:34:56.5',
      typeName: 'sql_variant',
    });
  });
});
