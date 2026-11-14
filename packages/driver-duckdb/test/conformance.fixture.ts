import { rmSync } from 'node:fs';
import { join } from 'node:path';

import { suiteError, type CellKind, type CellValue } from '@suite/contracts';
import type { ConformanceFixture, ConnectParams, TestEnv } from '@suite/driver-api';

import { duckdbDescriptor } from '../src';
import { BIG_TABLE_ROWS, SETUP_SQL } from './setup-sql';
import { params } from './support';

// The DuckDB conformance fixture (spec 02 §7.6, WP 5.4 plan §2.12). Databases are files in a temp folder; the
// standard objects are setup-sql.ts's, which the introspection tests share.

const sample = (column: string, sql: string, expected: CellValue, kind: CellKind) => ({
  column,
  insertSql: `INSERT INTO suite_types (${column}) VALUES (${sql})`,
  expected,
  kind,
});

/**
 * The samples are bound too (bindParameters). A MAP is left out: a bound JSON value reaches DuckDB as VARCHAR, whose
 * cast to MAP wants DuckDB's own `{k=1}` text. Edits write maps through literal(), which casts JSON to the column's
 * type (dialect.test.ts), and values.test.ts reads them.
 */
export const TYPE_SAMPLES: ConformanceFixture['typeSamples'] = [
  sample('c_integer', '42', 42, 'number'),
  sample('c_bigint', '9007199254740993', { $t: 'bigint', v: '9007199254740993' }, 'bigint'),
  sample('c_bigint', '-9223372036854775808', { $t: 'bigint', v: '-9223372036854775808' }, 'bigint'),
  sample(
    'c_hugeint',
    '170141183460469231731687303715884105727',
    { $t: 'bigint', v: '170141183460469231731687303715884105727' },
    'bigint',
  ),
  sample('c_double', '3.5', 3.5, 'number'),
  sample('c_decimal', '12345678901234.5678', { $t: 'decimal', v: '12345678901234.5678' }, 'decimal'),
  sample('c_varchar', "'héllo ''world'' 🦄'", "héllo 'world' 🦄", 'text'),
  sample('c_varchar', 'NULL', null, 'text'),
  sample('c_blob', "'\\xDE\\xAD\\xBE\\xEF\\x00'::BLOB", { $t: 'bytes', base64: '3q2+7wA=' }, 'binary'),
  sample('c_bool', 'true', true, 'boolean'),
  sample('c_date', "DATE '2026-09-30'", { $t: 'date', v: '2026-09-30' }, 'date'),
  sample('c_time', "TIME '13:45:00.123456'", { $t: 'time', v: '13:45:00.123456' }, 'time'),
  sample(
    'c_timestamp',
    "TIMESTAMP '2026-09-30 13:45:00.123'",
    { $t: 'timestamp', v: '2026-09-30 13:45:00.123', tz: false },
    'timestamp',
  ),
  sample(
    'c_timestamptz',
    "TIMESTAMPTZ '2026-09-30 15:45:00+02'",
    { $t: 'timestamp', v: '2026-09-30 13:45:00+00', tz: true },
    'timestamp',
  ),
  sample('c_interval', "INTERVAL '1 day 02:00:00'", { $t: 'interval', v: '1 day 02:00:00' }, 'interval'),
  sample('c_uuid', "'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'", 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', 'uuid'),
  sample('c_json', `'{"a":[1,2]}'`, { $t: 'json', v: '{"a":[1,2]}' }, 'json'),
  sample('c_list', '[1, 2, NULL]', { $t: 'json', v: '[1,2,null]' }, 'json'),
  sample('c_struct', "{'a': 1, 'b': 'x'}", { $t: 'json', v: '{"a":1,"b":"x"}' }, 'json'),
  sample('c_mood', "'sad'", 'sad', 'enum'),
];

const fileOf = (folder: string | null, name: string): string => {
  if (!folder) throw suiteError('INVALID_INPUT', 'DuckDB conformance needs TestEnv.tempDir');
  return join(folder, `${name}.duckdb`);
};

/** The fixture for databases kept in `tempDir`. */
export function createDuckdbFixture(tempDir: string): ConformanceFixture {
  const base = params({ applicationName: 'suite-conformance' });
  const paramsFor = (env: TestEnv, database: string): ConnectParams => ({
    ...base,
    file: fileOf(env.tempDir, database),
  });
  return {
    engine: 'duckdb',
    descriptor: duckdbDescriptor,
    adminParams: () => base,
    paramsFor,
    async createDatabase(_admin, name) {
      const session = await duckdbDescriptor.connect(
        { ...base, file: fileOf(tempDir, name), options: { create: 'true' } },
        new AbortController().signal,
      );
      await session.close();
    },
    dropDatabase(_admin, name) {
      const file = fileOf(tempDir, name);
      for (const suffix of ['', '.wal']) rmSync(`${file}${suffix}`, { force: true });
      return Promise.resolve();
    },
    setupSql: SETUP_SQL,
    // Far longer than `seconds`, and it keeps every thread busy until a cancel interrupts it.
    sleepSql: (seconds) =>
      `SELECT count(*) FROM range(${Math.max(1, Math.round(seconds)) * 1_000_000_000}) t(i) WHERE hash(i) % 7 = 0`,
    typeSamples: TYPE_SAMPLES,
    bigTableRows: BIG_TABLE_ROWS,
  };
}
