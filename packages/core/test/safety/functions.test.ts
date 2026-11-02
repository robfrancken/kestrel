import { sideEffectCalls, type SqlDialect } from '@suite/sql-tools';
import { describe, expect, it } from 'vitest';

import {
  ambiguity,
  OUTSIDE_FUNCTIONS,
  outsideFunction,
  reachesOutside,
} from '#core/runtime/safety/functions';
import { MYSQL_FUNCTIONS, PLAIN_READS, POSTGRES_FUNCTIONS } from './outside-sql';

// WP 5.17 plan §3.5: the functions that reach files, the network or SQL in a string, and the text the tokenizer can't
// read the way the server will, moved from the MCP bridge (WP 5.18 plan §3.2.1) so the gate can give origin `ai` the
// reason reachesOutside. MCP's own cases, unchanged; bridge-sql.test.ts checks the bridge still refuses them.

describe('reachesOutside', () => {
  it.each(
    POSTGRES_FUNCTIONS.flatMap((sql) =>
      ['postgres', 'cockroachdb', 'redshift'].map((engine) => [sql, engine]),
    ),
  )('%s reaches outside on %s', (sql, engine) => {
    expect(reachesOutside(sql, engine as SqlDialect, engine)).not.toBeNull();
  });

  it.each(MYSQL_FUNCTIONS.flatMap((sql) => ['mysql', 'mariadb'].map((engine) => [sql, engine])))(
    '%s reaches outside on %s',
    (sql, engine) => {
      expect(reachesOutside(sql, engine as SqlDialect, engine)).not.toBeNull();
    },
  );

  it('never matches text in strings, comments or a name that only starts the same', () => {
    for (const sql of PLAIN_READS) expect(reachesOutside(sql, 'postgres', 'postgres'), sql).toBeNull();
    expect(reachesOutside('SELECT "invoked" FROM t', 'mysql', 'mysql')).toBeNull();
  });

  it('SQLite and DuckDB have no list (DuckDB turns external access off at connect)', () => {
    for (const engine of ['sqlite', 'duckdb'] as const)
      expect(reachesOutside("SELECT pg_read_file('x'), load_file('y')", engine, engine), engine).toBeNull();
  });
});

describe('outsideFunction and ambiguity', () => {
  it('names the function as the server reads it: unquoted, case-folded, a listed schema counting', () => {
    expect(outsideFunction(`SELECT "PG_READ_FILE"('x')`, 'postgres', 'postgres')).toBe('pg_read_file');
    expect(outsideFunction('SELECT http_status_text(404)', 'postgres', 'postgres')).toBe('http_status_text');
    expect(
      outsideFunction(
        "SELECT aws_s3.table_import_from_s3('t', '', '', 'b', 'k', 'r')",
        'postgres',
        'postgres',
      ),
    ).toBe('aws_s3');
  });

  it('gives an engine without a list its dialect’s', () => {
    expect(OUTSIDE_FUNCTIONS['postgres']).toContain('pg_read_file');
    expect(outsideFunction("SELECT pg_read_file('x')", 'postgres', 'pg-fork')).toBe('pg_read_file');
  });

  it('says why a U&"…" name, UESCAPE or a MySQL backslash can be read two ways, and nothing else', () => {
    expect(ambiguity('SELECT U&"\\0070g_read_file"(\'x\')', 'postgres')).toMatch(/U&/);
    expect(ambiguity("SELECT U&'d!0061t' UESCAPE '!'", 'redshift')).toMatch(/UESCAPE/);
    expect(ambiguity("SELECT 'C:\\\\temp' AS path", 'mysql')).toMatch(/backslash/);
    expect(ambiguity("SELECT 'C:\\temp' AS path", 'postgres')).toBeNull();
    expect(ambiguity('SELECT u & "flags" FROM settings', 'postgres')).toBeNull();
  });
});

// WP 5.5 PR 2 (plan §2.11, approval change 4): ClickHouse's table functions, engines and dictionary sources that reach
// outside the server, the dictionary and server-setting functions, and prefix entries for the families the static list
// can't keep up with (`icebergS3Cluster`, `deltaLakeLocal`, …).
describe('ClickHouse', () => {
  const called = (sql: string) => outsideFunction(sql, 'clickhouse', 'clickhouse');

  it.each([
    ["SELECT * FROM s3('x')", 's3'],
    ["SELECT * FROM remote('h', db.t)", 'remote'],
    ["SELECT dictGet('d', 'a', 1)", 'dictget'],
    ["SELECT dictGetOrDefault('d', 'a', 1, 0)", 'dictgetordefault'],
    ["SELECT joinGet('j', 'v', 1)", 'joinget'],
    ["SELECT getMacro('shard')", 'getmacro'],
    ["SELECT getServerSetting('path')", 'getserversetting'],
    ["SELECT * FROM url('http://x', CSV)", 'url'],
    ["SELECT * FROM `URL`('http://x', CSV)", 'url'],
    ["SELECT * FROM jdbc('x', 't')", 'jdbc'],
    ["SELECT * FROM gcs('x')", 'gcs'],
  ])('%s calls %s', (sql, name) => {
    expect(called(sql)).toBe(name);
  });

  it.each([
    'icebergS3Cluster',
    'deltaLakeLocal',
    'hudiCluster',
    'paimonS3',
    'azureBlobStorageCluster',
    's3Cluster',
    'hdfsCluster',
    'urlCluster',
    'fileCluster',
    'remoteSecure',
    'mysqlx',
    'postgresqlx',
    'mongodb',
    'materializedPostgreSQL',
    'dataLakeCatalog',
  ])('refuses %s by its prefix or name', (name) => {
    expect(called(`SELECT * FROM ${name}('x')`)).toBe(name.toLowerCase());
  });

  it('reads a name in Unicode quotes, and calls with Unicode spaces before the parenthesis', () => {
    expect(called("SELECT * FROM “icebergS3Cluster”('x')")).toBe('icebergs3cluster');
    expect(called("SELECT * FROM url\u200b('x')")).toBe('url');
    expect(called("SELECT * FROM url\u0085('x')")).toBe('url');
  });

  it('takes the gate’s own list from sql-tools, families included', () => {
    for (const entry of sideEffectCalls('clickhouse'))
      expect(OUTSIDE_FUNCTIONS['clickhouse']).toContain(entry);
    for (const name of [
      'gcsCluster',
      'hive',
      'paimonAzure',
      'deltaLakeCluster',
      's3Queue',
      'distributed',
      'cassandra',
    ])
      expect(called(`SELECT * FROM ${name}('x')`), name).toBe(name.toLowerCase());
  });

  it('leaves local table functions alone', () => {
    for (const sql of [
      'SELECT count() FROM numbers(5)',
      'SELECT * FROM numbers_mt(5), zeros(1)',
      "SELECT * FROM generateRandom('a UInt8') LIMIT 1",
      "SELECT 's3(x)', url FROM t -- url('x')",
    ])
      expect(called(sql), sql).toBeNull();
  });

  it('says why a backslash in a quoted name can be read two ways', () => {
    expect(ambiguity("SELECT * FROM `ur\\l`('x')", 'clickhouse')).toMatch(/backslash/);
    expect(ambiguity("SELECT 'a\\b' AS s", 'clickhouse')).toBeNull();
    expect(reachesOutside("SELECT * FROM `s\\3`('x')", 'clickhouse', 'clickhouse')).not.toBeNull();
  });
});
