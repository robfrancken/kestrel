import type { SqlDialect } from '@suite/sql-tools';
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
