import type { Classification, SafetyReason, StatementKind } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { classify, opensFiles, tokenize, type SqlDialect } from '../index';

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
    // Hunt 8 D2: a trigger's body runs whenever the trigger fires, so a destructive statement in it makes the trigger
    // destructive. Without DELIMITER the splitter ends a MySQL block at its first `;`, so the corpus can't hold it.
    [
      'CREATE TRIGGER tr AFTER INSERT ON t FOR EACH ROW BEGIN DELETE FROM x; END',
      c('ddl', ['missingWhere', 'deleteAll']),
      'mysql',
    ],
    [
      'CREATE TRIGGER tr AFTER INSERT ON t FOR EACH ROW BEGIN UPDATE x SET a = 1 WHERE id = NEW.id; END',
      c('ddl'),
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

  // WP 5.4: DuckDB's statements that reach files or extensions. The engine refuses them too (external access off,
  // configuration locked); the gate refuses them first, with a clearer message.
  const DUCKDB_FILE_STATEMENTS = [
    "ATTACH 'x.duckdb' AS y",
    "COPY t TO '/tmp/x.csv'",
    "COPY t FROM '/tmp/x.csv'",
    'COPY t TO STDOUT',
    "COPY (SELECT 1) TO '/tmp/x.parquet' (FORMAT parquet)",
    "EXPORT DATABASE '/tmp/x'",
    "IMPORT DATABASE '/tmp/x'",
    'INSTALL httpfs',
    "INSTALL 'https://example.com/x.duckdb_extension'",
    'FORCE INSTALL httpfs',
    'LOAD httpfs',
    'LOAD json',
    'UPDATE EXTENSIONS',
  ];

  it.each(DUCKDB_FILE_STATEMENTS)('is true for DuckDB %j', (sql) => {
    expect(opensFiles(sql, 'duckdb')).toBe(true);
    expect(opensFiles(sql.toLowerCase(), 'duckdb')).toBe(true);
    expect(opensFiles(`/* first */ -- and\n${sql}`, 'duckdb')).toBe(true);
    expect(opensFiles(`SELECT 1; ${sql}`, 'duckdb')).toBe(true);
  });

  // DuckDB's EXPLAIN ANALYZE runs the statement: `EXPLAIN ANALYZE COPY t TO 'x'` writes the file.
  it.each([
    "EXPLAIN COPY t TO '/tmp/x.csv'",
    "EXPLAIN ANALYZE COPY t TO '/tmp/x.csv'",
    "explain (analyze) copy t to '/tmp/x.csv'",
    'EXPLAIN INSTALL httpfs',
    'EXPLAIN ANALYZE LOAD httpfs',
  ])('is true for DuckDB %j, through EXPLAIN', (sql) => {
    expect(opensFiles(sql, 'duckdb')).toBe(true);
  });

  it.each([
    "SELECT 'COPY x'",
    "-- ATTACH 'x'",
    'SELECT * FROM copy',
    'CREATE TABLE "load" (a INT)',
    'SELECT * FROM install, load',
    'UPDATE t SET a = 1 WHERE b = 2',
    'DETACH x',
    'EXPLAIN SELECT 1',
    'EXPLAIN ANALYZE FROM t',
    "SELECT * FROM read_csv('x.csv')",
  ])('is false for DuckDB %j', (sql) => {
    expect(opensFiles(sql, 'duckdb')).toBe(false);
  });

  // DuckDB's own spellings: the pragma forms of IMPORT DATABASE and COPY FROM DATABASE, a prepared statement, and
  // the Unicode spaces DuckDB's parser reads as spaces (U+00A0, U+2000–U+200B, U+202F, U+205F, U+3000, U+FEFF).
  it.each([
    "PRAGMA import_database('/tmp/x')",
    "PRAGMA copy_database('memory', 'other')",
    "PREPARE p AS COPY t TO '/tmp/x.csv'",
    "prepare p as export database '/tmp/x'",
    "\u00a0COPY t TO '/tmp/x.csv'",
    "COPY\u2003t TO '/tmp/x.csv'",
    "\ufeffCOPY t TO '/tmp/x.csv'",
    'INSTALL\u3000httpfs',
    "EXPLAIN\u200bANALYZE\u00a0COPY t TO '/tmp/x.csv'",
  ])('is true for DuckDB %j, as DuckDB spells it', (sql) => {
    expect(opensFiles(sql, 'duckdb')).toBe(true);
  });

  it.each<SqlDialect>(['postgres', 'mysql', 'mariadb', 'generic', 'sqlite'])(
    "leaves DuckDB's statements to %s's own rules",
    (dialect) => {
      for (const sql of DUCKDB_FILE_STATEMENTS)
        expect(opensFiles(sql, dialect), sql).toBe(dialect === 'sqlite' && sql.startsWith('ATTACH'));
    },
  );
});

// WP 5.4 review: DuckDB's parser replaces these Unicode spaces with ASCII ones before it reads the SQL, so they
// separate words; Postgres reads every non-ASCII character as part of a name.
describe('DuckDB spaces', () => {
  const types = (sql: string, dialect: SqlDialect) =>
    tokenize(sql, dialect)
      .filter((t) => t.type !== 'whitespace')
      .map((t) => [t.type, t.text]);

  it.each(['\u00a0', '\u2000', '\u2003', '\u200b', '\u202f', '\u205f', '\u3000', '\ufeff'])(
    'reads %j as a space on duckdb only',
    (space) => {
      expect(types(`SELECT${space}a`, 'duckdb')).toEqual([
        ['keyword', 'SELECT'],
        ['identifier', 'a'],
      ]);
      expect(types(`SELECT${space}a`, 'postgres')).toEqual([['identifier', `SELECT${space}a`]]);
    },
  );

  it('keeps the other non-ASCII characters in names, as DuckDB does', () => {
    expect(types('SELECT x\u1680y', 'duckdb')).toEqual([
      ['keyword', 'SELECT'],
      ['identifier', 'x\u1680y'],
    ]);
  });

  it('classifies what DuckDB runs', () => {
    expect(classify('EXPLAIN\u00a0ANALYZE DELETE FROM t', 'duckdb').kind).toBe('write');
    expect(classify("SELECT nextval\u00a0('s')", 'duckdb').kind).toBe('unknown');
  });
});
