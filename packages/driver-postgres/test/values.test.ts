import { describe, expect, it } from 'vitest';

import { builtinType, enumType, OID, type PgType } from '../src/types';
import { normalizeTimestamptz, toCellValue } from '../src/values';

const type = (oid: number): PgType => {
  const found = builtinType(oid);
  if (!found) throw new Error(`no built-in type ${oid}`);
  return found;
};
const value = (raw: string | null, oid: number) => toCellValue(raw, type(oid));

describe('toCellValue', () => {
  it('keeps NULL', () => {
    expect(value(null, OID.int4)).toBeNull();
  });

  it('maps small integers and floats to numbers', () => {
    expect(value('42', OID.int2)).toBe(42);
    expect(value('-2147483648', OID.int4)).toBe(-2147483648);
    expect(value('3.14', OID.float4)).toBe(3.14);
    expect(value('1.7976931348623157e+308', OID.float8)).toBe(1.7976931348623157e308);
    expect(value('Infinity', OID.float8)).toEqual({ $t: 'other', v: 'Infinity', typeName: 'float8' });
    expect(value('NaN', OID.float4)).toEqual({ $t: 'other', v: 'NaN', typeName: 'float4' });
  });

  it('keeps int8 beyond 2^53 as a bigint string, and safe ones as numbers', () => {
    expect(value('9007199254740991', OID.int8)).toBe(9007199254740991);
    expect(value('9007199254740993', OID.int8)).toEqual({ $t: 'bigint', v: '9007199254740993' });
    expect(value('-9223372036854775808', OID.int8)).toEqual({ $t: 'bigint', v: '-9223372036854775808' });
  });

  it('keeps numeric exactly as a decimal string', () => {
    const digits = '1234567890123456789012345678901234567890';
    expect(value(digits, OID.numeric)).toEqual({ $t: 'decimal', v: digits });
    expect(value('0.10', OID.numeric)).toEqual({ $t: 'decimal', v: '0.10' });
    expect(value('NaN', OID.numeric)).toEqual({ $t: 'decimal', v: 'NaN' });
  });

  it('maps booleans, text, uuid and json', () => {
    expect(value('t', OID.bool)).toBe(true);
    expect(value('f', OID.bool)).toBe(false);
    expect(value('héllo', OID.text)).toBe('héllo');
    expect(value('ab  ', OID.bpchar)).toBe('ab  ');
    expect(value('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', OID.uuid)).toBe(
      'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    );
    expect(value('{"a": [1, 2]}', OID.jsonb)).toEqual({ $t: 'json', v: '{"a": [1, 2]}' });
    expect(value('{"a":[1,2]}', OID.json)).toEqual({ $t: 'json', v: '{"a":[1,2]}' });
  });

  it('maps bytea in hex and escape output to binary with a 64-byte preview', () => {
    expect(value('\\x00ff10', OID.bytea)).toEqual({ $t: 'binary', size: 3, hex: '00ff10' });
    const long = value(`\\x${'ab'.repeat(100)}`, OID.bytea);
    expect(long).toEqual({ $t: 'binary', size: 100, hex: 'ab'.repeat(64) });
    expect(value('a\\000\\\\b', OID.bytea)).toEqual({ $t: 'binary', size: 4, hex: '61005c62' });
  });

  it('tags dates, times and intervals as returned', () => {
    expect(value('2026-09-30', OID.date)).toEqual({ $t: 'date', v: '2026-09-30' });
    expect(value('infinity', OID.date)).toEqual({ $t: 'date', v: 'infinity' });
    expect(value('13:45:00.123456', OID.time)).toEqual({ $t: 'time', v: '13:45:00.123456' });
    expect(value('13:45:00+02', OID.timetz)).toEqual({ $t: 'time', v: '13:45:00+02' });
    expect(value('2026-09-30 14:03:11.123', OID.timestamp)).toEqual({
      $t: 'timestamp',
      v: '2026-09-30 14:03:11.123',
      tz: false,
    });
    expect(value('1 year 2 mons 3 days 04:05:06', OID.interval)).toEqual({
      $t: 'interval',
      v: '1 year 2 mons 3 days 04:05:06',
    });
  });

  it('reads timestamptz in UTC whatever the session time zone', () => {
    expect(value('2026-09-30 16:03:11.123+02', OID.timestamptz)).toEqual({
      $t: 'timestamp',
      v: '2026-09-30 14:03:11.123+00',
      tz: true,
    });
  });

  it('parses arrays into tagged elements', () => {
    expect(value('{1,2,NULL}', OID.int4Array)).toEqual({ $t: 'array', v: [1, 2, null] });
    expect(value('{"a,b","c\\"d",NULL,""}', OID.textArray)).toEqual({
      $t: 'array',
      v: ['a,b', 'c"d', null, ''],
    });
    expect(value('{{1,2},{3,4}}', OID.int8Array)).toEqual({
      $t: 'array',
      v: [
        { $t: 'array', v: [1, 2] },
        { $t: 'array', v: [3, 4] },
      ],
    });
    expect(value('{"2026-01-01 05:00:00+05"}', OID.timestamptzArray)).toEqual({
      $t: 'array',
      v: [{ $t: 'timestamp', v: '2026-01-01 00:00:00+00', tz: true }],
    });
  });

  it('keeps enums as text and everything else as other', () => {
    expect(toCellValue('happy', enumType(90001, 'suite_mood'))).toBe('happy');
    expect(value('10.0.0.1', OID.inet)).toEqual({ $t: 'other', v: '10.0.0.1', typeName: 'inet' });
    expect(value('(1,2)', OID.point)).toEqual({ $t: 'other', v: '(1,2)', typeName: 'point' });
    expect(value('$1.00', OID.money)).toEqual({ $t: 'other', v: '$1.00', typeName: 'money' });
    expect(value('<a/>', OID.xml)).toEqual({ $t: 'other', v: '<a/>', typeName: 'xml' });
  });

  it('gives each type its CellKind and display name', () => {
    expect([OID.int4, OID.int8, OID.numeric, OID.bool, OID.text].map((oid) => type(oid).kind)).toEqual([
      'number',
      'bigint',
      'decimal',
      'boolean',
      'text',
    ]);
    expect(type(OID.int4Array)).toMatchObject({ name: 'int4[]', kind: 'array' });
    expect(type(OID.timestamptz)).toMatchObject({ name: 'timestamptz', kind: 'timestamp' });
    expect(enumType(90001, 'suite_mood')).toMatchObject({ name: 'suite_mood', kind: 'enum' });
  });
});

describe('normalizeTimestamptz', () => {
  it.each([
    ['2026-09-30 14:03:11+00', '2026-09-30 14:03:11+00'],
    ['2026-01-01 00:30:00+05:30', '2025-12-31 19:00:00+00'],
    ['2026-12-31 23:00:00.5-02', '2027-01-01 01:00:00.5+00'],
    ['2024-02-28 23:59:59.999999-01', '2024-02-29 00:59:59.999999+00'],
    ['1900-01-01 00:00:00+00:53:28', '1899-12-31 23:06:32+00'],
    ['0001-01-01 00:30:00+01 BC', '0002-12-31 23:30:00+00 BC'],
    ['0001-01-01 00:30:00+01', '0001-12-31 23:30:00+00 BC'],
    ['10000-01-01 00:00:00-01', '10000-01-01 01:00:00+00'],
    ['infinity', 'infinity'],
    ['-infinity', '-infinity'],
    ['not a timestamp', 'not a timestamp'],
  ])('%s → %s', (input, expected) => {
    expect(normalizeTimestamptz(input)).toBe(expected);
  });
});
