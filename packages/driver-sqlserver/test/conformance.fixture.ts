import type { CellKind, CellValue } from '@suite/contracts';
import type { ConformanceFixture, ConnectParams, DriverSession, TestEnv } from '@suite/driver-api';

import { sqlserverDescriptor } from '../src';
import { quoteIdentifier, stringLiteral } from '../src/dialect/quote';

// The conformance fixture for SQL Server (spec 02 §7.6, WP 5.3 plan §2.14). Each object that must start its batch
// (views, functions, procedures, triggers, schemas) is its own setupSql entry. suite_trg is on suite_orders, so the
// rowChanges group on suite_customers uses plain OUTPUT; row-changes.test.ts covers the trigger form.

export const BIG_TABLE_ROWS = 100_000;

interface Sample {
  column: string;
  type: string;
  /** The SQL value to insert. */
  value: string;
  expected: CellValue;
  kind: CellKind;
}

const SAMPLES: Sample[] = [
  { column: 't_tinyint', type: 'tinyint', value: '255', expected: 255, kind: 'number' },
  { column: 't_smallint', type: 'smallint', value: '-32768', expected: -32768, kind: 'number' },
  { column: 't_int', type: 'int', value: '-2147483648', expected: -2147483648, kind: 'number' },
  {
    column: 't_bigint_safe',
    type: 'bigint',
    value: '9007199254740991',
    expected: 9007199254740991,
    kind: 'bigint',
  },
  {
    column: 't_bigint',
    type: 'bigint',
    value: '-9223372036854775808',
    expected: { $t: 'bigint', v: '-9223372036854775808' },
    kind: 'bigint',
  },
  {
    column: 't_decimal',
    type: 'decimal(38,18)',
    value: '-12345678901234567890.123456789012345678',
    expected: { $t: 'decimal', v: '-12345678901234567890.123456789012345678' },
    kind: 'decimal',
  },
  {
    column: 't_numeric',
    type: 'numeric(5,2)',
    value: '-123.45',
    expected: { $t: 'decimal', v: '-123.45' },
    kind: 'decimal',
  },
  {
    column: 't_money',
    type: 'money',
    value: '922337203685477.5807',
    expected: { $t: 'decimal', v: '922337203685477.5807' },
    kind: 'decimal',
  },
  {
    column: 't_smallmoney',
    type: 'smallmoney',
    value: '-214748.3648',
    expected: { $t: 'decimal', v: '-214748.3648' },
    kind: 'decimal',
  },
  { column: 't_real', type: 'real', value: '1.5', expected: 1.5, kind: 'number' },
  {
    column: 't_float',
    type: 'float',
    value: '-1.7976931348623157E+308',
    expected: -1.7976931348623157e308,
    kind: 'number',
  },
  { column: 't_bit', type: 'bit', value: '1', expected: true, kind: 'boolean' },
  {
    column: 't_date',
    type: 'date',
    value: "'00010101'",
    expected: { $t: 'date', v: '0001-01-01' },
    kind: 'date',
  },
  {
    column: 't_time',
    type: 'time(7)',
    value: "'23:59:59.9999999'",
    expected: { $t: 'time', v: '23:59:59.9999999' },
    kind: 'time',
  },
  {
    column: 't_datetime',
    type: 'datetime',
    value: "'20261028 12:34:56.997'",
    expected: { $t: 'timestamp', v: '2026-10-28 12:34:56.997', tz: false },
    kind: 'timestamp',
  },
  {
    column: 't_smalldatetime',
    type: 'smalldatetime',
    value: "'20261028 12:34:56'",
    expected: { $t: 'timestamp', v: '2026-10-28 12:35:00', tz: false },
    kind: 'timestamp',
  },
  {
    column: 't_datetime2',
    type: 'datetime2(7)',
    value: "'9999-12-31T23:59:59.9999999'",
    expected: { $t: 'timestamp', v: '9999-12-31 23:59:59.9999999', tz: false },
    kind: 'timestamp',
  },
  {
    column: 't_datetimeoffset',
    type: 'datetimeoffset(7)',
    value: "'2026-10-28T12:34:56.1234567+10:00'",
    expected: { $t: 'timestamp', v: '2026-10-28 12:34:56.1234567 +10:00', tz: true },
    kind: 'timestamp',
  },
  {
    column: 't_datetimeoffset_half',
    type: 'datetimeoffset(7)',
    value: "'0001-01-01T00:00:00.0000000-05:30'",
    expected: { $t: 'timestamp', v: '0001-01-01 00:00:00.0000000 -05:30', tz: true },
    kind: 'timestamp',
  },
  {
    column: 't_uuid',
    type: 'uniqueidentifier',
    value: "'6F9619FF-8B86-D011-B42D-00C04FC964FF'",
    expected: '6F9619FF-8B86-D011-B42D-00C04FC964FF',
    kind: 'uuid',
  },
  {
    column: 't_nvarchar',
    type: 'nvarchar(50)',
    value: "N'café 🦅 漢字'",
    expected: 'café 🦅 漢字',
    kind: 'text',
  },
  { column: 't_varchar', type: 'varchar(50)', value: "'café'", expected: 'café', kind: 'text' },
  {
    column: 't_varbinary',
    type: 'varbinary(16)',
    value: '0xDEADBEEF',
    expected: { $t: 'bytes', base64: '3q2+7w==' },
    kind: 'binary',
  },
  {
    column: 't_xml',
    type: 'xml',
    value: `N'<a b="1"/>'`,
    expected: { $t: 'other', v: '<a b="1"/>', typeName: 'xml' },
    kind: 'other',
  },
  {
    column: 't_variant',
    type: 'sql_variant',
    value: 'CAST(42 AS int)',
    expected: { $t: 'other', v: '42', typeName: 'sql_variant' },
    kind: 'other',
  },
];

const SETUP_SQL: string[] = [
  `CREATE TABLE suite_customers (
     id int IDENTITY PRIMARY KEY,
     email nvarchar(255) NOT NULL CONSTRAINT suite_customers_email UNIQUE,
     name nvarchar(100) NULL,
     created_at datetime2 NOT NULL CONSTRAINT DF_suite_customers_created_at DEFAULT SYSUTCDATETIME()
   )`,
  `EXEC sys.sp_addextendedproperty @name = N'MS_Description', @value = N'Fixture customers',
     @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'suite_customers'`,
  `CREATE TABLE suite_orders (
     id int IDENTITY PRIMARY KEY,
     customer_id int NOT NULL,
     total decimal(10,2) NOT NULL CONSTRAINT DF_suite_orders_total DEFAULT 0,
     placed_at datetime2 NOT NULL,
     note nvarchar(200) NULL CONSTRAINT DF_suite_orders_note DEFAULT N'none',
     CONSTRAINT suite_orders_customer_fk FOREIGN KEY (customer_id) REFERENCES suite_customers (id) ON DELETE CASCADE,
     CONSTRAINT suite_orders_total_check CHECK (total >= 0)
   )`,
  'CREATE INDEX suite_orders_customer_placed ON suite_orders (customer_id, placed_at)',
  `CREATE TABLE suite_types (id int IDENTITY PRIMARY KEY, ${SAMPLES.map((s) => `${s.column} ${s.type}`).join(', ')})`,
  'CREATE TABLE suite_nokey (a int, b nvarchar(20))',
  `CREATE TABLE ${quoteIdentifier('Weird "Name" Tbl')} (id int PRIMARY KEY, ${quoteIdentifier('odd ]col')} int)`,
  'CREATE TABLE suite_big (id int PRIMARY KEY, payload nvarchar(20) NOT NULL)',
  `INSERT INTO suite_big (id, payload) SELECT TOP (${BIG_TABLE_ROWS}) n, CONCAT(N'row ', n % 10)
     FROM (SELECT ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS n FROM sys.all_objects a CROSS JOIN sys.all_objects b) AS numbers`,
  "INSERT INTO suite_customers (email, name) VALUES (N'ada@example.com', N'Ada'), (N'alan@example.com', N'Alan')",
  "INSERT INTO suite_orders (customer_id, total, placed_at) VALUES (1, 10.50, '2026-01-02T03:04:05')",
  'CREATE VIEW suite_view AS SELECT id, email FROM suite_customers',
  'CREATE FUNCTION suite_fn (@x int) RETURNS int AS BEGIN RETURN @x * 2 END',
  'CREATE PROCEDURE suite_proc AS SELECT 1 AS one',
  'CREATE TRIGGER suite_trg ON suite_orders AFTER INSERT AS SET NOCOUNT ON',
  'CREATE SEQUENCE suite_seq START WITH 1 INCREMENT BY 1',
  'CREATE TYPE suite_mood FROM nvarchar(10)',
  'CREATE SCHEMA suite_other',
  'CREATE TABLE suite_other.suite_customers (id int PRIMARY KEY)',
];

/** `hh:mm:ss`, as WAITFOR DELAY takes it. */
const delay = (seconds: number): string =>
  [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');

export function createSqlserverFixture(): ConformanceFixture {
  const base = (env: TestEnv, database: string): ConnectParams => ({
    host: env.host ?? '127.0.0.1',
    port: env.port ?? 1433,
    socketPath: null,
    user: env.user,
    password: env.password,
    database,
    file: null,
    ssl: { mode: 'require', ca: null, cert: null, key: null, servername: null },
    options: {},
    readOnly: false,
    applicationName: 'driver-sqlserver conformance',
    connectTimeoutMs: 30_000,
    statementTimeoutMs: null,
  });
  const exec = (session: DriverSession, sql: string) =>
    session.execute(sql, {
      signal: new AbortController().signal,
      batchSize: 100,
      onColumns: () => undefined,
      onRows: () => Promise.resolve(),
    });
  return {
    engine: 'sqlserver',
    descriptor: sqlserverDescriptor,
    adminParams: (env) => base(env, 'master'),
    paramsFor: (env, database) => base(env, database),
    createDatabase: async (admin, name) => {
      await exec(admin, `CREATE DATABASE ${quoteIdentifier(name)}`);
    },
    dropDatabase: async (admin, name) => {
      await exec(
        admin,
        `IF DB_ID(${stringLiteral(name)}) IS NOT NULL BEGIN ALTER DATABASE ${quoteIdentifier(name)} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ${quoteIdentifier(name)} END`,
      );
    },
    setupSql: SETUP_SQL,
    sleepSql: (seconds) => `WAITFOR DELAY '${delay(seconds)}'`,
    typeSamples: SAMPLES.map((s) => ({
      column: s.column,
      insertSql: `INSERT INTO suite_types (${s.column}) VALUES (${s.value})`,
      expected: s.expected,
      kind: s.kind,
    })),
    bigTableRows: BIG_TABLE_ROWS,
  };
}
