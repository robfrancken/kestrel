import { afterAll, describe, expect, it } from 'vitest';

import { collect } from './sessions';
import { closeAll, connect } from './servers';

// WP 5.5 Task 3.3 against ClickHouse 26.8 (the dev run): the typeSamples values of plan §2.15 arrive exact.

afterAll(closeAll);

const value = async (sql: string) => {
  const session = await connect();
  const opts = collect();
  await session.execute(`SELECT ${sql}`, opts);
  return { cell: opts.batches.flat()[0]?.[0], column: opts.columns?.[0] };
};

describe('values: ClickHouse 26.8', () => {
  it('keeps every typeSamples value exact', async () => {
    const cases: [string, unknown][] = [
      ['toUInt64(18446744073709551615)', { $t: 'bigint', v: '18446744073709551615' }],
      ['toInt64(-9223372036854775808)', { $t: 'bigint', v: '-9223372036854775808' }],
      ['toInt32(-2147483648)', -2147483648],
      [`toInt256('-${2n ** 255n}')`, { $t: 'bigint', v: `-${2n ** 255n}` }],
      [
        "toDecimal128('-12345678901234567890.123456789012345678', 18)",
        { $t: 'decimal', v: '-12345678901234567890.123456789012345678' },
      ],
      ['toFloat64(-1.7976931348623157e308)', -1.7976931348623157e308],
      ['nan', { $t: 'other', v: 'nan', typeName: 'Float64' }],
      [
        "toDateTime64('2026-10-28 12:34:56.123456789', 9, 'Asia/Kolkata')",
        { $t: 'timestamp', v: '2026-10-28 12:34:56.123456789 +05:30', tz: true },
      ],
      [
        "toDateTime('2026-07-01 09:30:00', 'America/St_Johns')",
        { $t: 'timestamp', v: '2026-07-01 09:30:00 -02:30', tz: true },
      ],
      ["toDate32('1900-01-01')", { $t: 'date', v: '1900-01-01' }],
      [
        '[1, NULL, 18446744073709551615]::Array(Nullable(UInt64))',
        { $t: 'array', v: [1, null, { $t: 'bigint', v: '18446744073709551615' }] },
      ],
      ["CAST((1, 'x'), 'Tuple(a UInt8, b String)')", { $t: 'json', v: '{"a":1,"b":"x"}' }],
      ["map('k', toUInt64(18446744073709551615))", { $t: 'json', v: '{"k":"18446744073709551615"}' }],
      ["toLowCardinality(toNullable('x'))", 'x'],
      ["CAST('a', 'Enum8(\\'a\\' = 1)')", 'a'],
      ["toUUID('61f0c404-5cb3-11e7-907b-a6006ad3dba0')", '61f0c404-5cb3-11e7-907b-a6006ad3dba0'],
      ["toIPv6('2001:db8::1')", '2001:db8::1'],
      ["toFixedString('ab\\0', 4)", 'ab\u0000\u0000'],
      ['true', true],
    ];
    for (const [sql, expected] of cases) expect((await value(sql)).cell, sql).toEqual(expected);
  });

  it('shows a DateTime without a zone in the session’s zone once SET', async () => {
    const session = await connect();
    await session.execute("SET session_timezone = 'Europe/Berlin'", collect());
    const opts = collect();
    await session.execute("SELECT toDateTime('2026-07-01 12:00:00')", opts);
    expect(opts.batches.flat()[0]?.[0]).toEqual({
      $t: 'timestamp',
      v: '2026-07-01 12:00:00 +02:00',
      tz: true,
    });
  });
});
