import type { Classification, SafetyReason, StatementKind } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { classify, opensFiles, type SqlDialect } from '../index';

// The classifier table lives in the corpus (test/corpus/*/classify.cases.sql). These tests cover what the corpus can't
// (text a splitter would trim) and the invariant every version must keep: nothing that can modify data is a read.
const c = (kind: StatementKind, reasons: SafetyReason[] = [], returnsRows = false): Classification => ({
  kind,
  destructive: reasons.some((reason) => reason !== 'unknownStatement'),
  reasons,
  returnsRows,
});

describe('classify', () => {
  // The classifier table is corpus cases (test/corpus/*/classify.cases.sql); these cover what the corpus can't.
  it.each<[string, Classification, SqlDialect?]>([
    ['  -- leading comment\n /* and another */ select 1', c('read', [], true)],
    ['-- only a comment', c('unknown', ['unknownStatement'])],
    // More than one statement (a MySQL script under DELIMITER, a multi-statement string): the riskiest wins.
    ['SELECT 1; DELETE FROM t', c('write', ['missingWhere', 'deleteAll'], true), 'mysql'],
    ['SELECT 1; DELETE FROM t', c('write', ['missingWhere', 'deleteAll'], true)],
    ['BEGIN; SELECT 1', c('transaction', [], true)],
    ['CREATE FUNCTION f() RETURNS int LANGUAGE sql BEGIN ATOMIC DELETE FROM t; END', c('ddl')],
    // A MySQL versioned comment the server may skip: classified both ways, the riskier reading wins.
    [
      "SELECT 1 /*!99999 ' */; DELETE FROM t; -- '*/",
      c('write', ['missingWhere', 'deleteAll'], true),
      'mysql',
    ],
    [
      "SELECT 1 /*M!999999 ' */; DELETE FROM t; -- '*/",
      c('write', ['missingWhere', 'deleteAll'], true),
      'mariadb',
    ],
    // MariaDB compound statements are not transactions.
    [
      'BEGIN NOT ATOMIC DELETE FROM t; END',
      c('unknown', ['missingWhere', 'deleteAll', 'unknownStatement']),
      'mariadb',
    ],
  ])('%s', (statement, expected, dialect = 'postgres') => {
    expect(classify(statement, dialect)).toEqual(expected);
  });

  // Every data-modifying form the README lists (WP 1.4 acceptance criterion 5).
  it.each<[SqlDialect, string]>([
    ['postgres', 'INSERT INTO t SELECT * FROM s'],
    ['postgres', 'UPDATE t SET a = 1'],
    ['postgres', 'DELETE FROM t'],
    ['postgres', 'MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE'],
    ['postgres', 'WITH x AS (UPDATE t SET a = 1 RETURNING *) SELECT * FROM x'],
    ['postgres', 'WITH x AS (SELECT 1), y AS (DELETE FROM t RETURNING *) SELECT * FROM x'],
    ['postgres', 'WITH x AS (INSERT INTO t VALUES (1) RETURNING *) SELECT * FROM x'],
    ['postgres', 'WITH x AS (SELECT 1) MERGE INTO t USING x ON true WHEN MATCHED THEN DELETE'],
    ['postgres', 'EXPLAIN ANALYZE UPDATE t SET a = 1'],
    ['postgres', 'EXPLAIN (ANALYZE) DELETE FROM t'],
    ['postgres', 'EXPLAIN ANALYZE WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x'],
    ['postgres', 'SELECT * INTO new_table FROM t'],
    ['postgres', "SELECT nextval('s')"],
    ['postgres', "COPY t FROM '/tmp/t.csv'"],
    ['postgres', 'COPY t FROM STDIN'],
    ['postgres', "COPY t TO '/tmp/t.csv'"],
    ['postgres', 'LOCK TABLE t'],
    ['postgres', 'REFRESH MATERIALIZED VIEW v'],
    ['postgres', 'VACUUM t'],
    ['postgres', 'DO $$ BEGIN DELETE FROM t; END $$'],
    ['postgres', 'CALL p()'],
    ['mysql', "SELECT * FROM t INTO OUTFILE '/tmp/t.csv'"],
    ['mysql', "SELECT * INTO DUMPFILE '/tmp/x' FROM t"],
    ['mysql', "LOAD DATA INFILE '/tmp/x' INTO TABLE t"],
    ['mysql', 'REPLACE INTO t VALUES (1)'],
    ['mysql', 'WITH x AS (SELECT 1) DELETE FROM t'],
    ['mysql', '/*!40000 ALTER TABLE t DISABLE KEYS */'],
    ['mariadb', 'DELETE FROM t RETURNING id'],
    ['sqlite', 'PRAGMA journal_mode = WAL'],
    ['sqlite', 'PRAGMA optimize'],
    ['sqlite', "SELECT load_extension('x')"],
    ['sqlite', "VACUUM INTO 'backup.db'"],
    ['sqlite', 'INSERT OR REPLACE INTO t VALUES (1)'],
    ['generic', 'SELECT * INTO t2 FROM t'],
  ])('never calls a data-modifying statement a read (%s: %s)', (dialect, statement) => {
    expect(classify(statement, dialect).kind).not.toBe('read');
  });
});

describe('opensFiles', () => {
  // ROB-124: the safety gate refuses these at every level, so user SQL can't open or write a file the user never chose.
  it.each([
    "ATTACH 'x' AS y",
    "ATTACH DATABASE 'x' AS y",
    "attach database 'x' as y",
    "aTtAcH 'x' AS y",
    "/* first */ ATTACH 'x' AS y",
    "-- first\nATTACH 'x' AS y",
    "ATTACH /* between */ DATABASE -- words\n 'x' AS y",
    "SELECT 1; ATTACH 'x' AS y",
    "ATTACH 'a' || 'b' AS y",
    "ATTACH ('a' || 'b') AS y",
    "VACUUM INTO 'x'",
    "VACUUM main INTO 'x'",
    'vacuum "main" into \'x\'',
    "VACUUM /* c */ INTO 'a' || 'b'",
    "SELECT 1; VACUUM INTO 'x'",
  ])('is true for SQLite %j', (sql) => {
    expect(opensFiles(sql, 'sqlite')).toBe(true);
  });

  it.each([
    'VACUUM',
    'VACUUM main',
    'DETACH y',
    'DETACH DATABASE y',
    "SELECT 'ATTACH x AS y'",
    "-- ATTACH 'x' AS y",
    'SELECT attach FROM t',
    'INSERT INTO t VALUES (1)',
    // SQLite's EXPLAIN only compiles the statement: it never opens the file.
    "EXPLAIN ATTACH 'x' AS y",
  ])('is false for SQLite %j', (sql) => {
    expect(opensFiles(sql, 'sqlite')).toBe(false);
  });

  it.each<SqlDialect>(['postgres', 'mysql', 'mariadb', 'generic'])('is false on %s', (dialect) => {
    expect(opensFiles('VACUUM t', dialect)).toBe(false);
    expect(opensFiles("ATTACH 'x' AS y", dialect)).toBe(false);
  });
});
