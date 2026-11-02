import type { CellKind, CellValue } from '@suite/contracts';
import type { ConformanceFixture, ConnectParams, DriverSession, TestEnv } from '@suite/driver-api';

import { clickhouseDescriptor } from '../src';

// The ClickHouse conformance fixture (spec 02 §7.6, WP 5.5 plan §2.15): the shared objects in ClickHouse's own SQL,
// over plain HTTP to the test service on this computer. ClickHouse has no unique constraints and no foreign keys, so
// suite_customers' email isn't unique and suite_orders references nothing (the run declares both cases); a
// data-skipping index stands for the composite index. suite_types' id comes from the clock, as ClickHouse has no
// auto-increment: each sample's row is the newest.

export const BIG_TABLE_ROWS = 100_000;

const base: Omit<ConnectParams, 'host' | 'port' | 'user' | 'password' | 'database' | 'fetch'> = {
  socketPath: null,
  file: null,
  ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'suite-conformance',
  connectTimeoutMs: 15_000,
  statementTimeoutMs: null,
};

const sample = (column: string, sql: string, expected: CellValue, kind: CellKind) => ({
  column,
  insertSql: `INSERT INTO suite_types (${column}) VALUES (${sql})`,
  expected,
  kind,
});

const INT256_MIN = `-${2n ** 255n}`;
const DECIMAL_76 = `${'1234567890'.repeat(6)}123456.0123456789`;

const TYPE_SAMPLES: ConformanceFixture['typeSamples'] = [
  sample('c_uint64', '18446744073709551615', { $t: 'bigint', v: '18446744073709551615' }, 'bigint'),
  sample('c_int64', '-9223372036854775808', { $t: 'bigint', v: '-9223372036854775808' }, 'bigint'),
  sample('c_int32', '-2147483648', -2147483648, 'number'),
  sample('c_int256', `'${INT256_MIN}'`, { $t: 'bigint', v: INT256_MIN }, 'bigint'),
  sample(
    'c_dec38',
    "'-12345678901234567890.123456789012345678'",
    { $t: 'decimal', v: '-12345678901234567890.123456789012345678' },
    'decimal',
  ),
  sample('c_dec76', `'${DECIMAL_76}'`, { $t: 'decimal', v: DECIMAL_76 }, 'decimal'),
  sample('c_float64', '-1.7976931348623157e308', -1.7976931348623157e308, 'number'),
  sample('c_float64', 'nan', { $t: 'other', v: 'nan', typeName: 'Float64' }, 'number'),
  sample(
    'c_dt64',
    "'2026-10-28 18:04:56.123456789'",
    { $t: 'timestamp', v: '2026-10-28 18:04:56.123456789 +05:30', tz: true },
    'timestamp',
  ),
  // St. John's in daylight time, -02:30.
  sample(
    'c_dt',
    "'2026-07-01 09:30:00'",
    { $t: 'timestamp', v: '2026-07-01 09:30:00 -02:30', tz: true },
    'timestamp',
  ),
  sample('c_date32', "'1900-01-01'", { $t: 'date', v: '1900-01-01' }, 'date'),
  sample(
    'c_array',
    '[1, NULL, 18446744073709551615]',
    { $t: 'array', v: [1, null, { $t: 'bigint', v: '18446744073709551615' }] },
    'array',
  ),
  sample('c_tuple', "(1, 'x')", { $t: 'json', v: '{"a":1,"b":"x"}' }, 'json'),
  sample(
    'c_map',
    "map('k', 18446744073709551615)",
    { $t: 'json', v: '{"k":"18446744073709551615"}' },
    'json',
  ),
  sample('c_lowcard', "'x'", 'x', 'text'),
  sample('c_lowcard', 'NULL', null, 'text'),
  sample('c_enum', "'a'", 'a', 'enum'),
  sample('c_uuid', "'61f0c404-5cb3-11e7-907b-a6006ad3dba0'", '61f0c404-5cb3-11e7-907b-a6006ad3dba0', 'uuid'),
  sample('c_ipv6', "'2001:db8::1'", '2001:db8::1', 'text'),
  sample('c_fixed', "'abc'", 'abc\u0000', 'text'),
  sample('c_bool', 'true', true, 'boolean'),
];

const SETUP_SQL = [
  `CREATE TABLE suite_customers (
  id Int32,
  email String COMMENT 'Where the customer is written to',
  name Nullable(String)
) ENGINE = MergeTree ORDER BY id COMMENT 'Customers of the conformance suite'`,
  `CREATE TABLE suite_orders (
  id Int32,
  customer_id Int32,
  created Date,
  total Decimal(10, 2),
  note Nullable(String),
  INDEX suite_orders_customer_created (customer_id, created) TYPE minmax GRANULARITY 1,
  CONSTRAINT suite_orders_total_positive CHECK total >= 0
) ENGINE = MergeTree ORDER BY (customer_id, id)`,
  `CREATE TABLE suite_types (
  id Int64 DEFAULT toUnixTimestamp64Nano(now64(9)),
  c_uint64 UInt64,
  c_int64 Int64,
  c_int32 Int32,
  c_int256 Int256,
  c_dec38 Decimal(38, 18),
  c_dec76 Decimal(76, 10),
  c_float64 Float64,
  c_dt64 DateTime64(9, 'Asia/Kolkata'),
  c_dt DateTime('America/St_Johns'),
  c_date32 Date32,
  c_array Array(Nullable(UInt64)),
  c_tuple Tuple(a UInt8, b String),
  c_map Map(String, UInt64),
  c_lowcard LowCardinality(Nullable(String)),
  c_enum Enum8('a' = 1, 'b' = 2),
  c_uuid UUID,
  c_ipv6 IPv6,
  c_fixed FixedString(4),
  c_bool Bool
) ENGINE = MergeTree ORDER BY id`,
  'INSERT INTO suite_types (c_int32) VALUES (1)',
  'CREATE TABLE suite_nokey (a Nullable(String), b Nullable(Int32)) ENGINE = Log',
  "INSERT INTO suite_nokey VALUES ('x', 1), ('x', 1)",
  'CREATE TABLE suite_big (id UInt32, label String) ENGINE = MergeTree ORDER BY id',
  `INSERT INTO suite_big SELECT number + 1, concat('row ', toString(number + 1)) FROM numbers(${BIG_TABLE_ROWS})`,
  'CREATE VIEW suite_view AS SELECT c.id, c.email, count(o.id) AS orders FROM suite_customers AS c ' +
    'LEFT JOIN suite_orders AS o ON o.customer_id = c.id GROUP BY c.id, c.email',
  'CREATE TABLE `Weird "Name" Tbl` (`Spaced "Col" ü` Nullable(String)) ENGINE = Log',
  "INSERT INTO suite_customers (id, email, name) VALUES (1, 'ann@example.com', 'Ann'), (2, 'bob@example.com', 'Bob')",
  "INSERT INTO suite_orders (id, customer_id, created, total) VALUES (1, 1, '2026-09-30', 12.5), (2, 2, '2026-10-01', 3)",
];

const quote = (name: string) => `\`${name.replaceAll('\\', '\\\\').replaceAll('`', '``')}\``;

export function createClickhouseFixture(fetch: NonNullable<ConnectParams['fetch']>): ConformanceFixture {
  const paramsFor = (env: TestEnv, database: string | null): ConnectParams => ({
    ...base,
    host: env.host,
    port: env.port,
    user: env.user,
    password: env.password,
    database,
    fetch,
  });
  const execute = async (admin: DriverSession, sql: string): Promise<void> => {
    await admin.execute(sql, {
      signal: new AbortController().signal,
      batchSize: 100,
      onColumns: () => undefined,
      onRows: () => Promise.resolve(),
    });
  };
  return {
    engine: 'clickhouse',
    descriptor: clickhouseDescriptor,
    adminParams: (env) => paramsFor(env, 'default'),
    paramsFor,
    createDatabase: (admin, name) => execute(admin, `CREATE DATABASE ${quote(name)}`),
    dropDatabase: (admin, name) => execute(admin, `DROP DATABASE IF EXISTS ${quote(name)} SYNC`),
    setupSql: SETUP_SQL,
    // One row back after `seconds` seconds: sleepEachRow sleeps at most 3 s a block, so each block holds one row.
    sleepSql: (seconds) =>
      `SELECT count() FROM numbers(${seconds}) WHERE sleepEachRow(1) = 0 SETTINGS max_block_size = 1`,
    typeSamples: TYPE_SAMPLES,
    bigTableRows: BIG_TABLE_ROWS,
  };
}
