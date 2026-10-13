import { rmSync } from 'node:fs';
import { join } from 'node:path';

import { suiteError, type CellKind, type CellValue } from '@suite/contracts';
import type { ConformanceFixture, ConnectParams, TestEnv } from '@suite/driver-api';

import { sqliteDescriptor } from '../src';

// The SQLite conformance fixture (spec 02 §7.6, WP 1.3 item 9). Databases are files in a temp folder. SQLite has
// no schemas, sequences, routines, enums or materialized views, so those standard objects are left out.

export const BIG_TABLE_ROWS = 100_000;

const base: ConnectParams = {
  host: null,
  port: null,
  socketPath: null,
  user: null,
  password: null,
  database: null,
  file: ':memory:',
  ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'suite-conformance',
  connectTimeoutMs: 10_000,
  statementTimeoutMs: null,
};

const sample = (column: string, sql: string, expected: CellValue, kind: CellKind) => ({
  column,
  insertSql: `INSERT INTO suite_types (${column}) VALUES (${sql})`,
  expected,
  kind,
});

export const TYPE_SAMPLES: ConformanceFixture['typeSamples'] = [
  sample('c_integer', '42', 42, 'number'),
  sample('c_integer', '9007199254740993', { $t: 'bigint', v: '9007199254740993' }, 'number'),
  sample('c_integer', '-9223372036854775808', { $t: 'bigint', v: '-9223372036854775808' }, 'number'),
  sample('c_bigint', '9223372036854775807', { $t: 'bigint', v: '9223372036854775807' }, 'bigint'),
  sample('c_real', '3.5', 3.5, 'number'),
  sample('c_real', '1.7976931348623157e308', 1.7976931348623157e308, 'number'),
  sample('c_numeric', '1.25', 1.25, 'number'),
  sample('c_text', "'héllo ''world'' 🦄'", "héllo 'world' 🦄", 'text'),
  sample('c_text', 'NULL', null, 'text'),
  sample('c_varchar', "'short'", 'short', 'text'),
  sample('c_blob', "X'DEADBEEF00'", { $t: 'bytes', base64: '3q2+7wA=' }, 'binary'),
  sample('c_date', "'2026-09-30'", { $t: 'date', v: '2026-09-30' }, 'date'),
  sample(
    'c_datetime',
    "'2026-09-30 13:45:00.123'",
    { $t: 'timestamp', v: '2026-09-30 13:45:00.123', tz: false },
    'timestamp',
  ),
  sample(
    'c_datetime',
    "'2026-09-30T13:45:00Z'",
    { $t: 'timestamp', v: '2026-09-30T13:45:00Z', tz: true },
    'timestamp',
  ),
  sample('c_boolean', '1', true, 'boolean'),
  sample('c_boolean', '0', false, 'boolean'),
  sample('c_json', `'{"a":[1,2]}'`, { $t: 'json', v: '{"a":[1,2]}' }, 'json'),
];

const SETUP_SQL = [
  `CREATE TABLE suite_customers ( /* Customers of the conformance suite */
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT
)`,
  `CREATE TABLE suite_orders (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES suite_customers (id) ON DELETE CASCADE,
  placed DATE NOT NULL,
  total REAL NOT NULL,
  note TEXT,
  CONSTRAINT suite_orders_total_positive CHECK (total >= 0)
)`,
  'CREATE INDEX suite_orders_customer_placed ON suite_orders (customer_id, placed)',
  `CREATE TRIGGER suite_trg AFTER INSERT ON suite_orders BEGIN
  UPDATE suite_orders SET note = coalesce(note, 'new') WHERE id = NEW.id;
END`,
  `CREATE TABLE suite_types (
  id INTEGER PRIMARY KEY,
  c_integer INTEGER,
  c_bigint BIGINT,
  c_real REAL,
  c_numeric NUMERIC,
  c_text TEXT,
  c_varchar VARCHAR(50),
  c_blob BLOB,
  c_date DATE,
  c_datetime DATETIME,
  c_boolean BOOLEAN,
  c_json JSON
)`,
  `INSERT INTO suite_types (c_integer, c_bigint, c_real, c_numeric, c_text, c_varchar, c_blob, c_date, c_datetime,
  c_boolean, c_json) VALUES (1, 2, 1.5, 2.5, 'text', 'varchar', X'01', '2026-01-01', '2026-01-01 00:00:00', 1, '{}')`,
  'INSERT INTO suite_types (id) VALUES (NULL)',
  'CREATE TABLE suite_nokey (a TEXT, b INTEGER)',
  "INSERT INTO suite_nokey VALUES ('x', 1), ('x', 1)",
  'CREATE TABLE suite_big (id INTEGER PRIMARY KEY, label TEXT NOT NULL)',
  `INSERT INTO suite_big (id, label)
  WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < ${BIG_TABLE_ROWS})
  SELECT x, 'row ' || x FROM n`,
  'CREATE VIEW suite_view AS SELECT c.id, c.email, count(o.id) AS orders FROM suite_customers c ' +
    'LEFT JOIN suite_orders o ON o.customer_id = c.id GROUP BY c.id',
  `CREATE TABLE "Weird ""Name"" Tbl" ("Spaced ""Col"" ü" TEXT)`,
  "INSERT INTO suite_customers (email, name) VALUES ('ann@example.com', 'Ann'), ('bob@example.com', 'Bob')",
  "INSERT INTO suite_orders (customer_id, placed, total) VALUES (1, '2026-09-30', 12.5), (2, '2026-10-01', 3)",
];

const fileOf = (folder: string | null, name: string): string => {
  if (!folder) throw suiteError('INVALID_INPUT', 'SQLite conformance needs TestEnv.tempDir');
  return join(folder, `${name}.sqlite`);
};

/** The fixture for databases kept in `tempDir`. */
export function createSqliteFixture(tempDir: string): ConformanceFixture {
  const paramsFor = (env: TestEnv, database: string): ConnectParams => ({
    ...base,
    file: fileOf(env.tempDir, database),
  });
  return {
    engine: 'sqlite',
    descriptor: sqliteDescriptor,
    adminParams: () => base,
    paramsFor,
    async createDatabase(_admin, name) {
      const session = await sqliteDescriptor.connect(
        { ...base, file: fileOf(tempDir, name), options: { create: 'true' } },
        new AbortController().signal,
      );
      await session.close();
    },
    dropDatabase(_admin, name) {
      const file = fileOf(tempDir, name);
      for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(`${file}${suffix}`, { force: true });
      return Promise.resolve();
    },
    setupSql: SETUP_SQL,
    // A long recursive CTE. Its rows are sparse but keep coming, so a cancel ends the worker thread at once
    // (cancel.test.ts covers statements that never hand a row back).
    sleepSql: (seconds) =>
      `WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n) ` +
      `SELECT x FROM n WHERE x % 1000 = 0 LIMIT ${Math.max(1, Math.round(seconds * 5000))}`,
    typeSamples: TYPE_SAMPLES,
    bigTableRows: BIG_TABLE_ROWS,
  };
}
