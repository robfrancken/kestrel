import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { DuckDBConnection } from '@duckdb/node-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { acquireInstance, type InstanceLease } from '../src/instances';
import type { Target } from '../src/target';
import { tempDir } from './support';

// WP 5.4 plan §2.5 (DUCK-5): every instance is locked down before any session connects. These run on a raw DuckDB
// connection, under the driver's sessions and the safety gate, so they prove what the engine itself refuses.

const dir = tempDir();
const own = join(dir, 'own.csv');
const other = join(dir, 'other.csv');
writeFileSync(own, 'id,name\n1,Ann\n');
writeFileSync(other, 'secret\n42\n');
const signal = new AbortController().signal;
const q = (path: string) => `'${path.replaceAll("'", "''")}'`;

const REFUSED = [
  // Reads of a file other than the connection's own: functions, a path in FROM, globs, raw text.
  `SELECT * FROM read_csv(${q(other)})`,
  `SELECT * FROM ${q(other)}`,
  `SELECT * FROM read_text(${q(other)})`,
  `SELECT * FROM read_blob(${q(other)})`,
  `SELECT * FROM glob(${q(join(dir, '*'))})`,
  // Remote reads (httpfs): never loaded, never fetched.
  "SELECT * FROM read_csv('https://example.com/x.csv')",
  "SELECT * FROM 'https://example.com/x.parquet'",
  "SELECT * FROM read_parquet('s3://bucket/x.parquet')",
  // Writes, attachments and extensions.
  `COPY (SELECT 1) TO ${q(join(dir, 'out.csv'))}`,
  `EXPORT DATABASE ${q(join(dir, 'export'))}`,
  `ATTACH ${q(join(dir, 'attached.duckdb'))} AS x`,
  'INSTALL httpfs',
  'LOAD httpfs',
  'CALL start_ui()',
  "CREATE PERSISTENT SECRET s (TYPE s3, KEY_ID 'a', SECRET 'b')",
  // The configuration is locked.
  'SET enable_external_access = true',
  'RESET lock_configuration',
  "SET allowed_paths = ['/']",
  "SET allowed_directories = ['/']",
  'SET autoload_known_extensions = true',
  'SET autoinstall_known_extensions = true',
  'SET errors_as_json = false',
  `SET temp_directory = ${q(dir)}`,
  `SET profiling_output = ${q(join(dir, 'profile.json'))}`,
];

const ALLOWED = [
  "SET TimeZone = 'Europe/Amsterdam'",
  'SET threads = 2',
  "SET memory_limit = '512MB'",
  "SET search_path = 'main'",
  'LOAD parquet',
  'LOAD json',
  'SELECT 42',
];

const TARGETS: [string, Target][] = [
  ['an in-memory database', { kind: 'memory' }],
  ['a database file', { kind: 'database', path: join(dir, 'shop.duckdb'), create: true }],
  ['a data file', { kind: 'data', path: own, reader: 'read_csv' }],
];

describe.each(TARGETS)('the locked-down instance of %s', (_, target) => {
  let lease: InstanceLease;
  let connection: DuckDBConnection;
  beforeAll(async () => {
    lease = await acquireInstance(target, false, signal);
    connection = await lease.instance.connect();
  });
  afterAll(async () => {
    connection.closeSync();
    await lease.release();
  });

  it('starts in UTC, with external access off and its configuration locked', async () => {
    const reader = await connection.runAndReadAll(
      "SELECT current_setting('TimeZone'), current_setting('enable_external_access'), " +
        "current_setting('lock_configuration'), current_setting('autoload_known_extensions'), " +
        "current_setting('autoinstall_known_extensions'), current_setting('allow_persistent_secrets')",
    );
    expect(reader.getRowsJson()).toEqual([['UTC', false, true, false, false, false]]);
  });

  it.each(REFUSED)('refuses %s', async (sql) => {
    await expect(connection.run(sql)).rejects.toThrow();
  });

  it('wrote, exported and attached nothing', () => {
    for (const name of ['out.csv', 'export', 'attached.duckdb', 'profile.json'])
      expect(existsSync(join(dir, name)), name).toBe(false);
  });

  it.each(ALLOWED)('allows %s', async (sql) => {
    await expect(connection.run(sql)).resolves.toBeDefined();
  });
});

describe('a data-file instance', () => {
  it('reads its own file, through its view and directly, and no other', async () => {
    const lease = await acquireInstance({ kind: 'data', path: own, reader: 'read_csv' }, false, signal);
    const connection = await lease.instance.connect();
    try {
      expect((await connection.runAndReadAll('SELECT name FROM "own"')).getRowsJson()).toEqual([['Ann']]);
      expect(
        (await connection.runAndReadAll(`SELECT count(*) FROM read_csv(${q(own)})`)).getRowsJson(),
      ).toEqual([['1']]);
      await expect(connection.run(`SELECT * FROM read_csv(${q(other)})`)).rejects.toThrow(
        /disabled by configuration/,
      );
    } finally {
      connection.closeSync();
      await lease.release();
    }
  });
});

describe('spilling', () => {
  it('still works with external access off', { timeout: 60_000 }, async () => {
    const lease = await acquireInstance({ kind: 'memory' }, false, signal);
    const connection = await lease.instance.connect();
    try {
      // Two threads under 128 MB, sorting about 200 MB of text: it can only finish by spilling to the temp folder.
      await connection.run('SET threads = 2');
      await connection.run("SET memory_limit = '128MB'");
      const reader = await connection.runAndReadAll(
        'SELECT count(*) FROM (SELECT md5(i::VARCHAR) s FROM range(4000000) t(i) ORDER BY s)',
      );
      expect(reader.getRowsJson()).toEqual([['4000000']]);
    } finally {
      connection.closeSync();
      await lease.release();
    }
  });
});
