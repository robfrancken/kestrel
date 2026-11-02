import { describe, expect, it } from 'vitest';

import { parseType } from '../src/type-name';
import { cellOf, columnMetaOf, ValueShapeError, zonedTimestamp } from '../src/values';
import { collect, connected } from './sessions';
import { fakeClickhouse } from './support/fake-clickhouse';

// Plan §2.7 (Q7): every ClickHouse type's CellValue, exact, and a failure for any shape the driver didn't ask for.

const cell = (value: unknown, type: string, zone = 'UTC') => cellOf(value, parseType(type), zone);
const shape = (value: unknown, type: string) => {
  try {
    cell(value, type);
  } catch (error) {
    return error instanceof ValueShapeError ? (error.settings ? 'settings' : 'shape') : error;
  }
  return 'none';
};

describe('cellOf', () => {
  it('keeps small integers as numbers, and 64-bit and wider ones exact', () => {
    expect(cell(-2147483648, 'Int32')).toBe(-2147483648);
    expect(cell('42', 'UInt64')).toBe(42);
    expect(cell('9007199254740991', 'Int64')).toBe(9007199254740991);
    expect(cell('18446744073709551615', 'UInt64')).toEqual({ $t: 'bigint', v: '18446744073709551615' });
    expect(cell('-9223372036854775808', 'Int64')).toEqual({ $t: 'bigint', v: '-9223372036854775808' });
    const int256 = `-${2n ** 255n}`;
    expect(cell(int256, 'Int256')).toEqual({ $t: 'bigint', v: int256 });
  });

  it('keeps floats as numbers, with inf, -inf and nan as text', () => {
    expect(cell(-1.7976931348623157e308, 'Float64')).toBe(-1.7976931348623157e308);
    expect(cell(1.5, 'Float32')).toBe(1.5);
    for (const text of ['inf', '-inf', 'nan'])
      expect(cell(text, 'Float64')).toEqual({ $t: 'other', v: text, typeName: 'Float64' });
  });

  it('keeps decimals as their exact text', () => {
    expect(cell('-12345678901234567890.123456789012345678', 'Decimal(38, 18)')).toEqual({
      $t: 'decimal',
      v: '-12345678901234567890.123456789012345678',
    });
  });

  it('reads booleans, strings, UUIDs, enums and IP addresses as they come', () => {
    expect(cell(true, 'Bool')).toBe(true);
    expect(cell('ab\u0000\u0000', 'FixedString(4)')).toBe('ab\u0000\u0000');
    expect(cell('61f0c404-5cb3-11e7-907b-a6006ad3dba0', 'UUID')).toBe('61f0c404-5cb3-11e7-907b-a6006ad3dba0');
    expect(cell('a', "Enum8('a' = 1)")).toBe('a');
    expect(cell('2001:db8::1', 'IPv6')).toBe('2001:db8::1');
    expect(cell('1.2.3.4', 'IPv4')).toBe('1.2.3.4');
  });

  it('reads dates, times and timestamps', () => {
    expect(cell('1900-01-01', 'Date32')).toEqual({ $t: 'date', v: '1900-01-01' });
    expect(cell('12:34:56.789', 'Time64(3)')).toEqual({ $t: 'time', v: '12:34:56.789' });
    expect(cell('2026-10-28T12:34:56.123456789Z', "DateTime64(9, 'Asia/Kolkata')")).toEqual({
      $t: 'timestamp',
      v: '2026-10-28 18:04:56.123456789 +05:30',
      tz: true,
    });
    expect(cell('2026-07-01T12:00:00Z', "DateTime('America/St_Johns')")).toEqual({
      $t: 'timestamp',
      v: '2026-07-01 09:30:00 -02:30',
      tz: true,
    });
  });

  it('shows a DateTime without its own zone in the session’s zone, else the server’s', () => {
    expect(cell('2026-07-01T12:00:00Z', 'DateTime', 'Europe/Berlin')).toMatchObject({
      v: '2026-07-01 14:00:00 +02:00',
    });
    expect(cell('2026-07-01T12:00:00Z', 'DateTime', 'UTC')).toMatchObject({
      v: '2026-07-01 12:00:00 +00:00',
    });
  });

  it('shows a zone Intl doesn’t know in UTC, still the right instant', () => {
    expect(zonedTimestamp('2026-07-01T12:00:00.5Z', 'Mars/Olympus')).toBe('2026-07-01 12:00:00.5 +00:00');
  });

  it('converts each array element as its own type', () => {
    expect(cell(['1', null, '18446744073709551615'], 'Array(Nullable(UInt64))')).toEqual({
      $t: 'array',
      v: [1, null, { $t: 'bigint', v: '18446744073709551615' }],
    });
    expect(cell([], 'Array(String)')).toEqual({ $t: 'array', v: [] });
  });

  it('shows tuples, maps, nested, JSON and geo types as JSON, 64-bit values staying strings', () => {
    expect(cell({ a: 1, b: 'x' }, 'Tuple(a UInt8, b String)')).toEqual({ $t: 'json', v: '{"a":1,"b":"x"}' });
    expect(cell({ k: '18446744073709551615' }, 'Map(String, UInt64)')).toEqual({
      $t: 'json',
      v: '{"k":"18446744073709551615"}',
    });
    expect(cell([1.5, 2], 'Point')).toEqual({ $t: 'json', v: '[1.5,2]' });
    expect(cell({ a: { b: 1 } }, 'JSON')).toEqual({ $t: 'json', v: '{"a":{"b":1}}' });
  });

  it('keeps Variant and Dynamic primitives, and objects as JSON', () => {
    expect(cell('x', 'Dynamic')).toBe('x');
    expect(cell(3, 'Variant(String, UInt8)')).toBe(3);
    expect(cell([1], 'Dynamic')).toEqual({ $t: 'json', v: '[1]' });
    expect(cell(null, 'Dynamic')).toBeNull();
  });

  it('unwraps LowCardinality and Nullable, and reads anything else as text', () => {
    expect(cell('x', 'LowCardinality(Nullable(String))')).toBe('x');
    expect(cell(null, 'LowCardinality(Nullable(String))')).toBeNull();
    expect(cell(null, 'Nullable(Decimal(9, 2))')).toBeNull();
    expect(cell(null, 'Nothing')).toBeNull();
    expect(cell('\u0001\u0002', 'AggregateFunction(sum, UInt64)')).toEqual({
      $t: 'other',
      v: '\u0001\u0002',
      typeName: 'AggregateFunction(sum, UInt64)',
    });
    expect(cell({ a: 1 }, 'Strange')).toEqual({ $t: 'other', v: '{"a":1}', typeName: 'Strange' });
  });

  it('fails on a shape the driver didn’t ask for: the SETTINGS hint where a query’s settings did it (Review Focus 1)', () => {
    expect(shape(1.1, 'Decimal(9, 2)')).toBe('settings');
    expect(shape(42, 'UInt64')).toBe('settings');
    expect(shape('1.5', 'Float64')).toBe('settings');
    expect(shape('2026-10-28 12:34:56.000000000', 'DateTime64(9)')).toBe('settings');
    expect(shape('2026-10-28 12:34:56', 'DateTime')).toBe('settings');
    expect(shape('1', 'Int32')).toBe('shape');
    expect(shape(null, 'String')).toBe('shape');
    expect(shape({ a: 1 }, 'Array(UInt8)')).toBe('shape');
    expect(shape('2026-13', 'Date')).toBe('shape');
    expect(shape(1, 'Bool')).toBe('shape');
  });
});

describe('columnMetaOf', () => {
  it('names the kind and nullability, with no source table', () => {
    expect(columnMetaOf({ name: 'n', type: 'Nullable(UInt64)' })).toEqual({
      name: 'n',
      typeName: 'Nullable(UInt64)',
      kind: 'bigint',
      nullable: true,
      source: null,
    });
    for (const [type, kind] of [
      ['Int32', 'number'],
      ['Float64', 'number'],
      ['Decimal(9, 2)', 'decimal'],
      ['Bool', 'boolean'],
      ['String', 'text'],
      ['UUID', 'uuid'],
      ['Date32', 'date'],
      ['DateTime64(3)', 'timestamp'],
      ['Time', 'time'],
      ["Enum8('a' = 1)", 'enum'],
      ['IPv4', 'text'],
      ['Array(UInt8)', 'array'],
      ['Map(String, UInt8)', 'json'],
      ['Dynamic', 'other'],
      ['LowCardinality(String)', 'text'],
    ] as const)
      expect(columnMetaOf({ name: 'c', type }).kind, type).toBe(kind);
    expect(columnMetaOf({ name: 'c', type: 'LowCardinality(Nullable(String))' }).nullable).toBe(true);
  });
});

describe('a statement whose SETTINGS change how values are sent (review of #511, M1)', () => {
  const hint = 'Remove the output_format_* and date_time_output_format settings.';

  it('is refused before anything is sent, at any depth: a Tuple or a Map would show a wrong value', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake);
    for (const sql of [
      "SELECT CAST((18446744073709551615,), 'Tuple(UInt64)') SETTINGS output_format_json_quote_64bit_integers = 0",
      "SELECT map('k', toUInt64(18446744073709551615)) SETTINGS output_format_json_quote_64bit_integers = 0",
      "SELECT * FROM (SELECT map('k', toDecimal64(1.10, 2)) AS m SETTINGS output_format_json_quote_decimals = 0)",
      'SELECT tuple(1, 2) AS t SETTINGS OUTPUT_FORMAT_JSON_NAMED_TUPLES_AS_OBJECTS = 0',
      "SELECT now() SETTINGS max_threads = 2, date_time_output_format = 'simple'",
      'INSERT INTO t SELECT * FROM s SETTINGS output_format_json_quote_denormals = 0',
    ])
      await expect(session.execute(sql, collect()), sql).rejects.toMatchObject({ code: 'QUERY_ERROR', hint });
    expect(fake.calls).toHaveLength(0);
  });

  // Review of #517, item 2: the setting that would unmask secrets in SHOW CREATE and SELECT, refused in a query too.
  it('refuses the setting that shows hidden secrets, in any query’s SETTINGS, before anything is sent', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake);
    for (const sql of [
      'SHOW CREATE TABLE s3_orders SETTINGS format_display_secrets_in_show_and_select = 1',
      'SELECT create_table_query FROM system.tables SETTINGS max_threads = 1, `FORMAT_DISPLAY_SECRETS_IN_SHOW_AND_SELECT` = 1',
      'SELECT * FROM (SELECT 1 SETTINGS format_display_secrets_in_show_and_select = 1)',
    ])
      await expect(session.execute(sql, collect()), sql).rejects.toMatchObject({
        code: 'QUERY_ERROR',
        hint: 'Remove format_display_secrets_in_show_and_select.',
      });
    expect(fake.calls).toHaveLength(0);
  });

  it('lets other settings, and the names elsewhere, through', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake);
    await session.execute('SELECT 1 SETTINGS max_threads = 2', collect());
    await session.execute("SELECT 'output_format_json_quote_decimals = 0'", collect());
    expect(fake.calls).toHaveLength(2);
  });
});
