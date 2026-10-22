import type { DuckDBConnection, DuckDBInstance } from '@duckdb/node-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { acquireInstance, type InstanceLease } from '../src/instances';
import { cellOf, columnMetaOf } from '../src/values';

// WP 5.4 plan §2.6 (DUCK-3): every DuckDB value as a CellValue, never lossy, never shifted by a time zone.

let lease: InstanceLease;
let instance: DuckDBInstance;
let connection: DuckDBConnection;
beforeAll(async () => {
  lease = await acquireInstance({ kind: 'memory' }, false, new AbortController().signal);
  instance = lease.instance;
  connection = await instance.connect();
});
afterAll(async () => {
  connection.closeSync();
  await lease.release();
});

/** The cells of the first row of `sql`, and its columns' metadata. */
async function first(sql: string) {
  const reader = await connection.runAndReadAll(sql);
  const types = reader.columnTypes();
  const names = reader.columnNames();
  return {
    cells: (reader.getRows()[0] ?? []).map((value, i) => cellOf(value, types[i]!)),
    columns: names.map((name, i) => columnMetaOf(name, types[i]!)),
  };
}

const one = async (expression: string) => (await first(`SELECT ${expression} AS v`)).cells[0];

describe('cellOf', () => {
  it.each([
    ['true', true],
    ['42::TINYINT', 42],
    ['4294967295::UINTEGER', 4294967295],
    ['9007199254740991::BIGINT', 9007199254740991],
    ['9007199254740993::BIGINT', { $t: 'bigint', v: '9007199254740993' }],
    [
      '170141183460469231731687303715884105727::HUGEINT',
      { $t: 'bigint', v: '170141183460469231731687303715884105727' },
    ],
    ['18446744073709551615::UBIGINT', { $t: 'bigint', v: '18446744073709551615' }],
    ['1.5::DOUBLE', 1.5],
    ["'NaN'::DOUBLE", { $t: 'other', v: 'NaN', typeName: 'DOUBLE' }],
    ["'-Infinity'::FLOAT", { $t: 'other', v: '-Infinity', typeName: 'FLOAT' }],
    ['123.4500::DECIMAL(10,4)', { $t: 'decimal', v: '123.4500' }],
    [
      '-9999999999999999999999999999.9999999999::DECIMAL(38,10)',
      { $t: 'decimal', v: '-9999999999999999999999999999.9999999999' },
    ],
    ["'héllo ''x'' 🦆'", "héllo 'x' 🦆"],
    ['\'{"a":[1,2]}\'::JSON', { $t: 'json', v: '{"a":[1,2]}' }],
    ["'\\xAA\\x00'::BLOB", { $t: 'bytes', base64: 'qgA=' }],
    ["'0101'::BIT", { $t: 'other', v: '0101', typeName: 'BIT' }],
    ["DATE '2026-09-30'", { $t: 'date', v: '2026-09-30' }],
    ["'infinity'::DATE", { $t: 'date', v: 'infinity' }],
    ["TIME '13:45:00.123456'", { $t: 'time', v: '13:45:00.123456' }],
    ["TIMETZ '13:45:00+02:00'", { $t: 'time', v: '13:45:00+02' }],
    ["TIMESTAMP '2026-09-30 13:45:00.123'", { $t: 'timestamp', v: '2026-09-30 13:45:00.123', tz: false }],
    [
      "TIMESTAMPTZ '2024-01-01 10:00:00.123456+02'",
      { $t: 'timestamp', v: '2024-01-01 08:00:00.123456+00', tz: true },
    ],
    [
      "INTERVAL '1 year 2 months 3 days 04:05:06.789'",
      { $t: 'interval', v: '1 year 2 months 3 days 04:05:06.789' },
    ],
    ["'6f9619ff-8b86-d011-b42d-00cf4fc964ff'::UUID", '6f9619ff-8b86-d011-b42d-00cf4fc964ff'],
    ["'b'::ENUM('a', 'b')", 'b'],
    ['NULL::INTEGER', null],
    ['[1, NULL]', { $t: 'json', v: '[1,null]' }],
    ['[1, 2, 3]::INTEGER[3]', { $t: 'json', v: '[1,2,3]' }],
    ["{'a': 42, 'b': '🦆'}", { $t: 'json', v: '{"a":42,"b":"🦆"}' }],
    ["MAP {'k': 1}", { $t: 'json', v: '{"k":1}' }],
    ["MAP {1: 'a'}", { $t: 'json', v: '[[1,"a"]]' }],
    ['union_value(num := 2)::UNION(num INTEGER, str VARCHAR)', { $t: 'json', v: '{"num":2}' }],
    [
      '[170141183460469231731687303715884105727::HUGEINT]',
      { $t: 'json', v: '[170141183460469231731687303715884105727]' },
    ],
    ['[1.50::DECIMAL(4,2)]', { $t: 'json', v: '[1.50]' }],
    ["['NaN'::DOUBLE, 'infinity'::DOUBLE]", { $t: 'json', v: '["NaN","Infinity"]' }],
    ["['infinity'::DATE]", { $t: 'json', v: '["infinity"]' }],
    ["{'d': DATE '2026-01-02', 'b': '\\x01'::BLOB}", { $t: 'json', v: '{"d":"2026-01-02","b":"\\\\x01"}' }],
  ])('maps %s', async (expression, expected) => {
    expect(await one(expression)).toEqual(expected);
  });

  it('formats TIMESTAMPTZ in UTC whatever the machine and the session zone', async () => {
    await connection.run("SET TimeZone = 'Pacific/Kiritimati'");
    try {
      expect(await one("TIMESTAMPTZ '2024-01-01 10:00:00+02'")).toEqual({
        $t: 'timestamp',
        v: '2024-01-01 08:00:00+00',
        tz: true,
      });
    } finally {
      await connection.run("SET TimeZone = 'UTC'");
    }
  });
});

describe('columnMetaOf', () => {
  it('names the type and its kind, with no source', async () => {
    const { columns } = await first(
      "SELECT 1::INTEGER a, 1::BIGINT b, 1.5::DECIMAL(4,1) c, 'x' d, '{}'::JSON e, '\\x00'::BLOB f, true g, " +
        "DATE '2026-01-01' h, TIME '01:00' i, TIMESTAMP '2026-01-01' j, INTERVAL 1 DAY k, uuid() l, " +
        "'a'::ENUM('a') m, [1] n, {'x': 1} o, 1.5::DOUBLE p",
    );
    expect(columns.map((c) => [c.name, c.typeName, c.kind])).toEqual([
      ['a', 'INTEGER', 'number'],
      ['b', 'BIGINT', 'bigint'],
      ['c', 'DECIMAL(4,1)', 'decimal'],
      ['d', 'VARCHAR', 'text'],
      ['e', 'JSON', 'json'],
      ['f', 'BLOB', 'binary'],
      ['g', 'BOOLEAN', 'boolean'],
      ['h', 'DATE', 'date'],
      ['i', 'TIME', 'time'],
      ['j', 'TIMESTAMP', 'timestamp'],
      ['k', 'INTERVAL', 'interval'],
      ['l', 'UUID', 'uuid'],
      ['m', "ENUM('a')", 'enum'],
      ['n', 'INTEGER[]', 'json'],
      ['o', 'STRUCT("x" INTEGER)', 'json'],
      ['p', 'DOUBLE', 'number'],
    ]);
    expect(columns.every((c) => c.nullable === null && c.source === null)).toBe(true);
  });
});
