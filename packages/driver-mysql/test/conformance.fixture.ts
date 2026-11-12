import type { CellKind, CellValue } from '@suite/contracts';
import type { ConformanceFixture, ConnectParams, DriverSession, TestEnv } from '@suite/driver-api';

import { mariadbDescriptor, mysqlDescriptor } from '../src';
import { quoteIdentifier } from '../src/dialect/quote';
import type { Flavor } from '../src/flavor';

// The conformance fixture for MySQL and MariaDB (spec 02 §7.6, WP 1.2 item 11). One builder for both flavours; they
// differ only where the engines do: MariaDB has sequences, and the zero-date samples relax sql_mode for their own
// statement with SET STATEMENT … FOR (MariaDB) or a SET_VAR hint (MySQL).
//
// The suite's time-zone test is skipped: the server converts TIMESTAMP columns to the session's time_zone by design,
// so a session in another zone reads other text. DATETIME is never shifted; timezone.integration.test.ts proves both.
//
// Standard objects MySQL lacks: suite_matview (no materialized views) and suite_mood (ENUM is a column type, not a type
// object). suite_other.suite_customers would need a second, fixed-name database on a server every worktree shares, so it is
// left out; introspect.integration.test.ts covers references across databases instead.

export const BIG_TABLE_ROWS = 100_000;

interface Sample {
  column: string;
  type: string;
  /** The SQL value to insert. */
  value: string;
  expected: CellValue;
  kind: CellKind;
  /** Zero dates need a sql_mode without NO_ZERO_DATE and strict mode. */
  relaxed?: boolean;
}

/** SRID 0, then little-endian WKB for POINT(1 2): MySQL's internal geometry bytes. */
const POINT_1_2 = '000000000101000000000000000000f03f0000000000000040';

const SAMPLES: Sample[] = [
  { column: 't_tinyint', type: 'TINYINT', value: '-128', expected: -128, kind: 'number' },
  { column: 't_tinyint_u', type: 'TINYINT UNSIGNED', value: '255', expected: 255, kind: 'number' },
  { column: 't_tinyint1', type: 'TINYINT(1)', value: '1', expected: 1, kind: 'number' },
  { column: 't_smallint', type: 'SMALLINT', value: '-32768', expected: -32768, kind: 'number' },
  { column: 't_smallint_u', type: 'SMALLINT UNSIGNED', value: '65535', expected: 65535, kind: 'number' },
  { column: 't_mediumint', type: 'MEDIUMINT', value: '-8388608', expected: -8388608, kind: 'number' },
  {
    column: 't_mediumint_u',
    type: 'MEDIUMINT UNSIGNED',
    value: '16777215',
    expected: 16777215,
    kind: 'number',
  },
  { column: 't_int', type: 'INT', value: '-2147483648', expected: -2147483648, kind: 'number' },
  { column: 't_int_u', type: 'INT UNSIGNED', value: '4294967295', expected: 4294967295, kind: 'number' },
  {
    column: 't_bigint_safe',
    type: 'BIGINT',
    value: '9007199254740991',
    expected: 9007199254740991,
    kind: 'bigint',
  },
  {
    column: 't_bigint',
    type: 'BIGINT',
    value: '-9223372036854775808',
    expected: { $t: 'bigint', v: '-9223372036854775808' },
    kind: 'bigint',
  },
  {
    column: 't_bigint_u',
    type: 'BIGINT UNSIGNED',
    value: '18446744073709551615',
    expected: { $t: 'bigint', v: '18446744073709551615' },
    kind: 'bigint',
  },
  {
    column: 't_decimal',
    type: 'DECIMAL(65,30)',
    value: '-12345678901234567890123456789012345.123456789012345678901234567890',
    expected: { $t: 'decimal', v: '-12345678901234567890123456789012345.123456789012345678901234567890' },
    kind: 'decimal',
  },
  { column: 't_float', type: 'FLOAT', value: '1.5', expected: 1.5, kind: 'number' },
  {
    column: 't_double',
    type: 'DOUBLE',
    value: '3.141592653589793',
    expected: 3.141592653589793,
    kind: 'number',
  },
  { column: 't_bit1', type: 'BIT(1)', value: "b'1'", expected: true, kind: 'boolean' },
  {
    column: 't_bit8',
    type: 'BIT(8)',
    value: "b'10100101'",
    expected: { $t: 'bytes', base64: 'pQ==' },
    kind: 'binary',
  },
  { column: 't_char', type: 'CHAR(5)', value: "'ab'", expected: 'ab', kind: 'text' },
  { column: 't_varchar', type: 'VARCHAR(50)', value: "'héllo 🦄 表'", expected: 'héllo 🦄 表', kind: 'text' },
  {
    column: 't_text',
    type: 'TEXT',
    value: "'line one\\nline two'",
    expected: 'line one\nline two',
    kind: 'text',
  },
  {
    column: 't_binary',
    type: 'BINARY(4)',
    value: "X'00010203'",
    expected: { $t: 'bytes', base64: 'AAECAw==' },
    kind: 'binary',
  },
  {
    column: 't_varbinary',
    type: 'VARBINARY(10)',
    value: "X'ff00'",
    expected: { $t: 'bytes', base64: '/wA=' },
    kind: 'binary',
  },
  {
    column: 't_blob',
    type: 'BLOB',
    value: "X'deadbeef'",
    expected: { $t: 'bytes', base64: '3q2+7w==' },
    kind: 'binary',
  },
  {
    column: 't_json',
    type: 'JSON',
    value: '\'{"a": [1, "x", null]}\'',
    expected: { $t: 'json', v: '{"a": [1, "x", null]}' },
    kind: 'json',
  },
  {
    column: 't_date',
    type: 'DATE',
    value: "'2026-09-30'",
    expected: { $t: 'date', v: '2026-09-30' },
    kind: 'date',
  },
  {
    column: 't_date_zero',
    type: 'DATE',
    value: "'0000-00-00'",
    expected: { $t: 'date', v: '0000-00-00' },
    kind: 'date',
    relaxed: true,
  },
  {
    column: 't_time',
    type: 'TIME',
    value: "'-838:59:59'",
    expected: { $t: 'time', v: '-838:59:59' },
    kind: 'time',
  },
  {
    column: 't_datetime6',
    type: 'DATETIME(6)',
    value: "'2026-09-30 13:45:00.123456'",
    expected: { $t: 'timestamp', v: '2026-09-30 13:45:00.123456', tz: false },
    kind: 'timestamp',
  },
  {
    column: 't_datetime_zero',
    type: 'DATETIME',
    value: "'0000-00-00 00:00:00'",
    expected: { $t: 'timestamp', v: '0000-00-00 00:00:00', tz: false },
    kind: 'timestamp',
    relaxed: true,
  },
  {
    column: 't_timestamp',
    type: 'TIMESTAMP NULL',
    value: "'2026-09-30 13:45:00'",
    expected: { $t: 'timestamp', v: '2026-09-30 13:45:00', tz: false },
    kind: 'timestamp',
  },
  { column: 't_year', type: 'YEAR', value: '2026', expected: { $t: 'date', v: '2026' }, kind: 'date' },
  { column: 't_enum', type: "ENUM('a','b''c')", value: "'b''c'", expected: "b'c", kind: 'enum' },
  { column: 't_set', type: "SET('x','y','z')", value: "'x,z'", expected: 'x,z', kind: 'enum' },
  {
    column: 't_geometry',
    type: 'GEOMETRY',
    value: "ST_GeomFromText('POINT(1 2)')",
    expected: { $t: 'other', v: POINT_1_2, typeName: 'GEOMETRY' },
    kind: 'other',
  },
];

function insertSql(flavor: Flavor, sample: Sample): string {
  const insert = `INSERT INTO suite_types (${sample.column}) VALUES (${sample.value})`;
  if (!sample.relaxed) return insert;
  return flavor === 'mariadb'
    ? `SET STATEMENT sql_mode = '' FOR ${insert}`
    : // MySQL ignores SET_VAR(sql_mode = ''); any non-empty mode without NO_ZERO_DATE and strict mode works.
      `INSERT /*+ SET_VAR(sql_mode = 'ALLOW_INVALID_DATES') */ INTO suite_types (${sample.column}) VALUES (${sample.value})`;
}

export function setupSql(flavor: Flavor): string[] {
  const digits = Array.from({ length: 10 }, (_, d) => `(${d})`).join(',');
  return [
    `CREATE TABLE suite_customers (
       id INT AUTO_INCREMENT PRIMARY KEY,
       email VARCHAR(200) NOT NULL,
       name VARCHAR(100) NULL,
       created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
       UNIQUE KEY suite_customers_email (email)
     ) COMMENT 'Fixture customers'`,
    `CREATE TABLE suite_orders (
       id INT AUTO_INCREMENT PRIMARY KEY,
       customer_id INT NOT NULL,
       total DECIMAL(10,2) NOT NULL DEFAULT 0.00,
       placed_at DATETIME NOT NULL,
       note VARCHAR(200) DEFAULT 'none',
       KEY suite_orders_customer_placed (customer_id, placed_at),
       CONSTRAINT suite_orders_customer_fk FOREIGN KEY (customer_id) REFERENCES suite_customers (id) ON DELETE CASCADE,
       CONSTRAINT suite_orders_total_check CHECK (total >= 0)
     )`,
    `CREATE TABLE suite_types (id INT AUTO_INCREMENT PRIMARY KEY, ${SAMPLES.map((s) => `${s.column} ${s.type}`).join(', ')})`,
    'CREATE TABLE suite_nokey (a INT, b VARCHAR(20))',
    `CREATE TABLE ${quoteIdentifier('Weird "Name" Tbl')} (id INT PRIMARY KEY, ${quoteIdentifier('odd `col`')} INT)`,
    'CREATE TABLE suite_digits (d INT PRIMARY KEY)',
    `INSERT INTO suite_digits VALUES ${digits}`,
    'CREATE TABLE suite_big (id INT PRIMARY KEY, payload VARCHAR(20) NOT NULL)',
    `INSERT INTO suite_big SELECT a.d + 10 * b.d + 100 * c.d + 1000 * e.d + 10000 * f.d + 1, CONCAT('row ', a.d)
       FROM suite_digits a, suite_digits b, suite_digits c, suite_digits e, suite_digits f`,
    "INSERT INTO suite_customers (email, name) VALUES ('ada@example.com', 'Ada'), ('alan@example.com', 'Alan')",
    "INSERT INTO suite_orders (customer_id, total, placed_at) VALUES (1, 10.50, '2026-01-02 03:04:05')",
    'CREATE VIEW suite_view AS SELECT id, email FROM suite_customers',
    'CREATE FUNCTION suite_fn(x INT) RETURNS INT DETERMINISTIC RETURN x * 2',
    'CREATE PROCEDURE suite_proc() BEGIN SELECT 1; END',
    "CREATE TRIGGER suite_trg BEFORE INSERT ON suite_orders FOR EACH ROW SET NEW.note = COALESCE(NEW.note, 'none')",
    ...(flavor === 'mariadb' ? ['CREATE SEQUENCE suite_seq START WITH 1 INCREMENT BY 1'] : []),
  ];
}

export function createMysqlFixture(flavor: Flavor): ConformanceFixture {
  const base = (env: TestEnv, database: string | null): ConnectParams => ({
    host: env.host ?? '127.0.0.1',
    port: env.port ?? 3306,
    socketPath: null,
    user: env.user,
    password: env.password,
    database,
    file: null,
    ssl: { mode: 'prefer', ca: null, cert: null, key: null, servername: null },
    options: {},
    readOnly: false,
    applicationName: 'driver-mysql conformance',
    connectTimeoutMs: 10_000,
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
    engine: flavor,
    descriptor: flavor === 'mariadb' ? mariadbDescriptor : mysqlDescriptor,
    adminParams: (env) => base(env, null),
    paramsFor: (env, database) => base(env, database),
    createDatabase: async (admin, name) => {
      await exec(admin, `CREATE DATABASE ${quoteIdentifier(name)} CHARACTER SET utf8mb4`);
    },
    dropDatabase: async (admin, name) => {
      await exec(admin, `DROP DATABASE IF EXISTS ${quoteIdentifier(name)}`);
    },
    setupSql: setupSql(flavor),
    // A bare SELECT SLEEP() answers a KILL QUERY from another session with 1 and no error, so the activity group's
    // cancel couldn't tell; in a filter on a row (a materialised one-row derived table) it fails with 1317 (WP 5.10).
    sleepSql: (seconds) =>
      `SELECT 1 FROM (SELECT 1 AS n UNION SELECT 1) AS suite_sleep WHERE SLEEP(${seconds}) = 0`,
    typeSamples: SAMPLES.map((s) => ({
      column: s.column,
      insertSql: insertSql(flavor, s),
      expected: s.expected,
      kind: s.kind,
    })),
    bigTableRows: BIG_TABLE_ROWS,
  };
}
