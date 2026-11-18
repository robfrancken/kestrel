import type { Classification, SafetyReason, StatementKind } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { classify, opensFiles, splitStatements, tokenize } from '../index';

// WP 5.6 PR 2 (PGC-5, approval changes 2-4 and 6): CockroachDB's SQL is part of the postgres rules, so a PostgreSQL
// connection that reaches CockroachDB is guarded the same way. Every case runs under both dialects, with one answer.
const c = (kind: StatementKind, reasons: SafetyReason[] = [], returnsRows = false): Classification => ({
  kind,
  destructive: reasons.some((reason) => reason !== 'unknownStatement'),
  reasons,
  returnsRows,
});
const DELETES: SafetyReason[] = ['missingWhere', 'deleteAll'];
const UNKNOWN: SafetyReason[] = ['unknownStatement'];

const both = (cases: [string, Classification][]) =>
  cases.flatMap(([sql, expected]) => [
    [sql, 'cockroachdb', expected] as const,
    [sql, 'postgres', expected] as const,
  ]);

describe('CockroachDB statement sources ([ … ])', () => {
  it.each(
    both([
      ['SELECT * FROM [DELETE FROM t RETURNING id]', c('write', DELETES, true)],
      ['SELECT * FROM [(DELETE FROM t RETURNING id)]', c('write', DELETES, true)],
      ['SELECT * FROM [((DELETE FROM t RETURNING id))] AS d', c('write', DELETES, true)],
      [
        'SELECT * FROM t JOIN [UPDATE u SET a = 1 RETURNING id] AS x USING (id)',
        c('write', ['missingWhere'], true),
      ],
      ['SELECT * FROM t, [UPSERT INTO u VALUES (1) RETURNING id]', c('write', [], true)],
      ['SELECT * FROM ([INSERT INTO u VALUES (1) RETURNING id])', c('write', [], true)],
      ['SELECT * FROM [FOO bar]', c('unknown', UNKNOWN, true)],
      ['SELECT * FROM [53 AS t]', c('unknown', UNKNOWN, true)],
      ['SELECT * FROM [DELETE FROM t RETURNING id', c('unknown', UNKNOWN, true)],
      ['SELECT * FROM [SHOW TABLES]', c('read', [], true)],
      ['SELECT * FROM [SHOW BACKUPS IN $1]', c('unknown', UNKNOWN, true)],
      ['SELECT * FROM [EXPLAIN SELECT 1]', c('read', [], true)],
      ['SELECT * FROM [SELECT * FROM [DELETE FROM t RETURNING id]]', c('write', DELETES, true)],
      // Subscripts and arrays after a value stay as they were.
      ['SELECT a[1], a[i], ARRAY[1, 2], b[1:2], "key"[1], (x)[1], y[1][2] FROM t', c('read', [], true)],
      ["SELECT '{1,2}'::int[] AS a, $1[1]", c('read', [], true)],
      // A bracket after a key word fails closed: quote the name.
      ['SELECT key[1] FROM t', c('unknown', UNKNOWN, true)],
      // A function called by its id can't be checked by name, wherever it appears.
      ['SELECT [FUNCTION 1074]()', c('unknown', UNKNOWN, true)],
      ["SELECT 'a' ILIKE [FUNCTION 1074]('b')", c('unknown', UNKNOWN, true)],
      // Every kind of statement looks inside its statement sources.
      ['INSERT INTO t SELECT * FROM [DELETE FROM u RETURNING id]', c('write', DELETES)],
      ['CREATE TABLE x AS SELECT * FROM [DELETE FROM t RETURNING id]', c('ddl', DELETES)],
      ['WITH x AS (SELECT * FROM [DELETE FROM t RETURNING id]) SELECT 1', c('write', DELETES, true)],
      ['SHOW JOBS SELECT id FROM [DELETE FROM t RETURNING id]', c('write', DELETES, true)],
      // The DELETE's own WHERE, not the one inside the source, decides.
      ['DELETE FROM t USING [SELECT 1 AS x WHERE true] AS s', c('write', DELETES)],
      ['DELETE FROM t USING [SELECT 1 AS x] AS s WHERE t.id = s.x', c('write')],
      // A plain EXPLAIN runs nothing, so its statement sources don't either.
      ['EXPLAIN SELECT * FROM [DELETE FROM t RETURNING id]', c('read', [], true)],
      ['EXPLAIN ANALYZE SELECT * FROM [DELETE FROM t RETURNING id]', c('write', DELETES, true)],
    ]),
  )('%s (%s)', (sql, dialect, expected) => {
    expect(classify(sql, dialect)).toEqual(expected);
  });
});

describe("CockroachDB's b'…' bytes literals", () => {
  it.each(
    both([
      // The review focus's payload: b'x\'' ends after the escaped quote, so the DELETE is code, not string.
      ["SELECT b'x\\'', id FROM [DELETE FROM t RETURNING id] --'", c('write', DELETES, true)],
      ["SELECT B'1010'", c('read', [], true)],
      ["SELECT b'\\\\', B'1'", c('read', [], true)],
      ["SET default_transaction_read_only = b'off'", c('session', ['disablesReadOnly'])],
    ]),
  )('%s (%s)', (sql, dialect, expected) => {
    expect(classify(sql, dialect)).toEqual(expected);
  });

  it.each(['postgres', 'cockroachdb'] as const)("ends a statement after b'\\'' (%s)", (dialect) => {
    expect(splitStatements("SELECT b'\\''; DELETE FROM t; --'", dialect).map((range) => range.text)).toEqual([
      "SELECT b'\\''",
      'DELETE FROM t',
    ]);
    expect(splitStatements("SELECT xb'\\'; DELETE FROM t; --'", dialect).map((range) => range.text)).toEqual([
      "SELECT xb'\\'",
      'DELETE FROM t',
    ]);
  });

  it("reads a lowercase b'…' as one string and B'…' as a word and a string", () => {
    const strings = (sql: string) =>
      tokenize(sql, 'postgres')
        .filter((token) => token.type === 'string')
        .map((token) => token.text);
    expect(strings("SELECT b'x\\'y', B'10', xb'1'")).toEqual(["b'x\\'y'", "'10'", "'1'"]);
  });
});

describe('CockroachDB cluster settings, internal functions and UPSERT', () => {
  it.each(
    both([
      ['SET CLUSTER SETTING kv.rangefeed.enabled = true', c('ddl')],
      ['SET CLUSTER SETTING sql.defaults.default_int_size = 4', c('ddl')],
      ['RESET CLUSTER SETTING x', c('ddl')],
      [
        'SET CLUSTER SETTING sql.defaults.default_transaction_read_only = off',
        c('ddl', ['disablesReadOnly']),
      ],
      ["SET application_name = 'x'", c('session')],
      ['SET default_transaction_read_only = off', c('session', ['disablesReadOnly'])],
      // Q3: crdb_internal's functions, however the schema is written.
      ['SELECT crdb_internal.reset_sql_stats()', c('unknown', UNKNOWN)],
      ['SELECT "crdb_internal".reset_sql_stats()', c('unknown', UNKNOWN)],
      ['SELECT "CRDB_INTERNAL".f()', c('unknown', UNKNOWN)],
      ['SELECT crdb_internal /* a */ . /* b */ reset_sql_stats()', c('unknown', UNKNOWN)],
      ['SELECT "crdb_internal" /* x */ . reset_sql_stats()', c('unknown', UNKNOWN)],
      ['SELECT defaultdb.crdb_internal.reset_sql_stats()', c('unknown', UNKNOWN)],
      ['SELECT * FROM crdb_internal.cluster_queries', c('read', [], true)],
      ['SELECT crdb_internal.f', c('read', [], true)],
      // A search path naming crdb_internal would let an unqualified call reach it.
      ['SET search_path = crdb_internal', c('unknown', UNKNOWN)],
      ['SET search_path = public, crdb_internal', c('unknown', UNKNOWN)],
      ["SET SESSION search_path TO 'public, crdb_internal'", c('unknown', UNKNOWN)],
      ['SET search_path = "CRDB_INTERNAL"', c('unknown', UNKNOWN)],
      ['SET search_path = public', c('session')],
      // A search path with no value isn't a plain one.
      ['SET search_path', c('unknown', UNKNOWN)],
      ["SELECT set_config('search_path', 'crdb_internal', false)", c('unknown', UNKNOWN)],
      ["SELECT set_config('search_path', 'public,crdb_internal', false)", c('unknown', UNKNOWN)],
      ["SELECT set_config('search_path', 'public', false)", c('session', [], true)],
      // SHOW and SET evaluate expressions on CockroachDB (SHOW JOBS <select>, SHOW JOB <expr>).
      ['SHOW JOBS SELECT crdb_internal.reset_sql_stats()::INT', c('unknown', UNKNOWN, true)],
      ["SHOW JOB nextval('s')", c('unknown', UNKNOWN, true)],
      ['SET application_name = crdb_internal.f()', c('unknown', UNKNOWN)],
      ['UPSERT INTO t VALUES (1)', c('write')],
      ['UPSERT INTO t VALUES (1) RETURNING *', c('write', [], true)],
      ['WITH x AS (UPSERT INTO t VALUES (1) RETURNING id) SELECT 1', c('write', [], true)],
    ]),
  )('%s (%s)', (sql, dialect, expected) => {
    expect(classify(sql, dialect)).toEqual(expected);
  });

  it('keeps an unqualified call after SET search_path = crdb_internal from running on a read-only connection', () => {
    // The batch is unknown, and its SET piece is: the gate refuses it before the call reaches the server.
    const sql = 'SET search_path = crdb_internal; SELECT reset_sql_stats()';
    for (const dialect of ['postgres', 'cockroachdb'] as const) {
      expect(classify(sql, dialect).kind).toBe('unknown');
      const [set] = splitStatements(sql, dialect);
      expect(classify(set!.text, dialect)).toEqual(c('unknown', UNKNOWN));
    }
  });
});

describe('CockroachDB EXPLAIN, jobs and external storage', () => {
  it.each(
    both([
      ['EXPLAIN ANALYZE UPSERT INTO t VALUES (1)', c('write', [], true)],
      ["EXPLAIN ANALYZE EXPORT INTO CSV 'nodelocal://1/x' FROM SELECT 1", c('unknown', UNKNOWN, true)],
      ['EXPLAIN ANALYZE (DEBUG) DELETE FROM t', c('write', DELETES, true)],
      ['EXPLAIN ANALYZE VERBOSE DELETE FROM t WHERE true', c('write', DELETES, true)],
      ['EXPLAIN ANALYZE VERBOSE SELECT 1', c('read', [], true)],
      ['EXPLAIN (VERBOSE) SELECT 1', c('read', [], true)],
      ['EXPLAIN VERBOSE SELECT 1', c('read', [], true)],
      ['EXPLAIN UPSERT INTO t VALUES (1)', c('read', [], true)],
      ['EXPLAIN (OPT, VERBOSE) DELETE FROM t', c('read', [], true)],
      ['EXPLAIN ANALYZE SET CLUSTER SETTING x = 1', c('ddl', [], true)],
      ['EXPLAIN ANALYZE BACKUP INTO $1', c('unknown', UNKNOWN, true)],
      // An ANALYZE option counts whatever its value: stricter than Postgres for (ANALYZE false), never looser.
      ['EXPLAIN (ANALYZE false) DELETE FROM t', c('write', DELETES, true)],
      ["EXPORT INTO CSV 'nodelocal://1/x' FROM TABLE t", c('unknown', UNKNOWN)],
      ["IMPORT INTO t CSV DATA ('nodelocal://1/x')", c('unknown', UNKNOWN)],
      ["BACKUP INTO 's3://b'", c('unknown', UNKNOWN)],
      ["RESTORE FROM LATEST IN 's3://b'", c('unknown', UNKNOWN)],
      ["SHOW BACKUP 's3://b/x'", c('unknown', UNKNOWN)],
      ["SHOW BACKUPS IN 's3://b'", c('unknown', UNKNOWN)],
      ['SHOW JOBS', c('read', [], true)],
      ['SHOW CLUSTER SETTING kv.rangefeed.enabled', c('read', [], true)],
      ["SELECT * FROM t AS OF SYSTEM TIME '-10s'", c('read', [], true)],
      // A CTE body that is BACKUP fails closed.
      ["WITH x AS (BACKUP INTO 's3://b' AS OF SYSTEM TIME '-10s') SELECT 1", c('unknown', UNKNOWN, true)],
      ["CANCEL QUERY '1a2b'", c('unknown', UNKNOWN)],
      ['PAUSE JOB 1', c('unknown', UNKNOWN)],
      ['RESUME JOBS SELECT 1', c('unknown', UNKNOWN)],
    ]),
  )('%s (%s)', (sql, dialect, expected) => {
    expect(classify(sql, dialect)).toEqual(expected);
  });

  // Postgres's EXPLAIN is strict now; generic SQL (any other engine) still reads an option list's ANALYZE value.
  it.each<[string, Classification]>([
    ['EXPLAIN (ANALYZE false) DELETE FROM t', c('read', [], true)],
    ['EXPLAIN (COSTS, ANALYSE) DELETE FROM t', c('write', DELETES, true)],
    ['EXPLAIN (ANALYZE', c('unknown', UNKNOWN)],
  ])('%s (generic)', (sql, expected) => {
    expect(classify(sql, 'generic')).toEqual(expected);
  });

  it('finds a file statement behind EXPLAIN VERBOSE, and none behind a PREPARE without AS', () => {
    expect(opensFiles("EXPLAIN VERBOSE ATTACH 'x.db'", 'duckdb')).toBe(true);
    expect(opensFiles('PREPARE copy_rows', 'duckdb')).toBe(false);
  });
});

// The MCP plan's review ("In the general gate"): `\0070` spells `p`, so these call pg_terminate_backend, pg_read_file
// and dblink_exec by names no list holds. Every Postgres-family dialect fails closed on them.
describe('Unicode-escaped names', () => {
  it.each(
    (['postgres', 'cockroachdb', 'redshift'] as const).flatMap((dialect) =>
      [
        'SELECT U&"\\0070g_terminate_backend"(pid) FROM pg_stat_activity',
        'SELECT U&"\\0070g_read_file"(\'/etc/passwd\')',
        "SELECT u&\"\\0064blink_exec\"('host=evil','DELETE FROM t')",
        "SELECT U&\"!0070g_read_file\" UESCAPE '!' ('/etc/passwd')",
        "SELECT 'a' UESCAPE '!'",
        'WITH x AS (SELECT U&"\\0070g_terminate_backend"(1)) SELECT 1',
      ].map((sql) => [sql, dialect] as const),
    ),
  )('%s (%s)', (sql, dialect) => {
    expect(classify(sql, dialect)).toMatchObject({ kind: 'unknown' });
    expect(classify(sql, dialect).reasons).toContain('unknownStatement');
  });

  it.each(
    both([
      // Without the adjacent &, U is a column: `u & "x"` is a bitwise and.
      ['SELECT u & "x" FROM t', c('read', [], true)],
      ['SELECT u &"x", u& "y" FROM t', c('read', [], true)],
      ['SELECT U&1 FROM t', c('read', [], true)],
      // A Unicode-escaped string is a value, not a name.
      ["SELECT U&'\\0041' AS a", c('read', [], true)],
    ]),
  )('%s (%s)', (sql, dialect, expected) => {
    expect(classify(sql, dialect)).toEqual(expected);
  });
});

describe('COPY (<statement>) TO STDOUT', () => {
  // Postgres and CockroachDB both copy the rows of a data-modifying statement with RETURNING.
  it.each(
    both([
      ['COPY (DELETE FROM t RETURNING id) TO STDOUT', c('write', DELETES, true)],
      ['COPY (UPSERT INTO t VALUES (1) RETURNING id) TO STDOUT', c('write', [], true)],
      ['COPY (SELECT * FROM [DELETE FROM t RETURNING id]) TO STDOUT', c('write', DELETES, true)],
      ['COPY (SELECT 1) TO STDOUT', c('read', [], true)],
      ["COPY (SELECT 1) TO '/tmp/x'", c('write')],
      ['COPY (DELETE FROM t RETURNING id', c('write')],
    ]),
  )('%s (%s)', (sql, dialect, expected) => {
    expect(classify(sql, dialect)).toEqual(expected);
  });
});
