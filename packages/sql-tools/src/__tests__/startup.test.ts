import { describe, expect, it } from 'vitest';

import {
  breaksEscaping,
  startupProblems,
  STARTUP_SQL_MAX_STATEMENTS,
  type SqlDialect,
  type StartupProblemReason,
} from '../index';
import { engineRefusal } from '../startup';

type Engine = Exclude<SqlDialect, 'generic'>;
const PG: Engine[] = ['postgres'];
const MY: Engine[] = ['mysql', 'mariadb'];
const ALL: Engine[] = ['postgres', 'mysql', 'mariadb', 'sqlite'];

// Spec 10.5 §7.3 "The startup rule": session settings and reads only.
const ALLOWED: [string, Engine[]][] = [
  ['SET search_path = app, public', PG],
  ["SET statement_timeout = '30s'", PG],
  ['SET ROLE app', PG],
  ['RESET search_path', PG],
  ['SELECT 1', ALL],
  ['SHOW search_path', PG],
  ['SHOW VARIABLES', MY],
  ['SET NAMES utf8mb4', MY],
  ["SET SESSION sql_mode = 'ANSI'", MY],
  ['SET @x = 1', MY],
  ['SET @autocommit = 1', MY],
  ["SET @x = 'autocommit'", MY],
  ['PRAGMA foreign_keys = ON', ['sqlite']],
  ['PRAGMA busy_timeout = 5000', ['sqlite']],
  ['  -- note\n SELECT 1;  ', ALL],
  // `/*!` means nothing there, and on MySQL a `/*!` inside a string or another comment is only text.
  ['/*!99999 USE other */ SELECT 1', ['postgres', 'sqlite']],
  ["SELECT '/*!99999 USE other */'", MY],
  ['-- /*!99999 USE other */\nSELECT 1', MY],
  ['# /*!99999 USE other */\nSELECT 1', MY],
  ['/* /*!99999 USE other */ SELECT 1', MY],
  ['/* ! not executable */ SELECT 1', MY],
  // Character sets that keep the escaping of quotes intact, by name, in every form SET takes.
  ["SET NAMES 'utf8mb4'", MY],
  ['SET NAMES latin1 COLLATE latin1_swedish_ci', MY],
  ['SET NAMES utf8mb4 COLLATE "utf8mb4_bin"', MY],
  ['SET CHARACTER SET utf8mb4', MY],
  ['SET CHARSET binary', MY],
  ["SET character_set_results = 'utf8mb4'", MY],
  ['SET @@session.character_set_client = utf8mb4, @x = 1', MY],
  ['SET collation_connection = utf8mb4_0900_ai_ci', MY],
  ["SET @character_set_client = 'gbk'", MY],
  ["SET @x = 'gbk', @y = 'sjis'", MY],
  ["SELECT 'SET NAMES gbk'", MY],
];

const REFUSED: [string, Engine[], StartupProblemReason][] = [
  ['INSERT INTO t VALUES (1)', ALL, 'notAllowed'],
  ['CREATE TABLE t (a int)', ALL, 'notAllowed'],
  ['BEGIN', ALL, 'notAllowed'],
  ['COMMIT', ALL, 'notAllowed'],
  ['USE shop', MY, 'switchesDatabase'],
  ['SET GLOBAL x = 1', MY, 'changesServer'],
  ['SET PERSIST x = 1', MY, 'changesServer'],
  ['SET PERSIST_ONLY x = 1', MY, 'changesServer'],
  ['SET @@global.x = 1', MY, 'changesServer'],
  ['SET SESSION a = 1, @@global.x = 2', MY, 'changesServer'],
  ['SET @@GLOBAL.x = 1', MY, 'changesServer'],
  ['SET @@`global`.x = 1', MY, 'changesServer'],
  ['SET @@global.`max_connections` = 1', MY, 'changesServer'],
  ['SET `autocommit` = 0', MY, 'notAllowed'],
  ['SET @@session.`autocommit` = 0', MY, 'notAllowed'],
  ['SET @@`session`.`autocommit` = 0', MY, 'notAllowed'],
  ['SET `AutoCommit` = 0', MY, 'notAllowed'],
  ['SET SESSION a = 1, GLOBAL b = 2', MY, 'changesServer'],
  ['SET autocommit = 0', MY, 'notAllowed'],
  ['SET autocommit=OFF', MY, 'notAllowed'],
  ['SET AutoCommit = 1', MY, 'notAllowed'],
  ['SET SESSION autocommit = 0', MY, 'notAllowed'],
  ['SET LOCAL autocommit = 0', MY, 'notAllowed'],
  ['SET @@autocommit = 0', MY, 'notAllowed'],
  ['SET @@session.autocommit = 0', MY, 'notAllowed'],
  ['SET @@local.autocommit=0', MY, 'notAllowed'],
  ['SET /* x */ autocommit /* y */ = 0', MY, 'notAllowed'],
  ['/*!40101 SET autocommit = 0 */', MY, 'executableComment'],
  ['SET NAMES utf8mb4, autocommit = 0', MY, 'notAllowed'],
  // `SET STATEMENT … FOR` runs any statement with the settings changed for it (MariaDB).
  ['SET STATEMENT max_statement_time=1 FOR DELETE FROM t', MY, 'notAllowed'],
  ['SET STATEMENT max_statement_time=1 FOR DROP TABLE t', MY, 'notAllowed'],
  ['SET STATEMENT max_statement_time=1 FOR INSERT INTO t VALUES (1)', MY, 'notAllowed'],
  ['SET STATEMENT max_statement_time=1 FOR USE x', MY, 'notAllowed'],
  ['SET STATEMENT max_statement_time=1 FOR SELECT 1', MY, 'notAllowed'],
  ['set /* x */ statement max_statement_time=1 for select 1', MY, 'notAllowed'],
  // Double-quoted names count as names: a statement before can turn ANSI_QUOTES on.
  ['SET "autocommit" = 0', MY, 'notAllowed'],
  ['SET @@session."autocommit" = 0', MY, 'notAllowed'],
  ['SET "auto""commit" = 0, "AutoCommit" = 0', MY, 'notAllowed'],
  ['SET @@"global".x = 1', MY, 'changesServer'],
  ['SET @x = "global"', MY, 'changesServer'],
  ["ATTACH 'x' AS y", ['sqlite'], 'notAllowed'],
  ['SELECT "load_extension"(\'x\')', ['sqlite'], 'notAllowed'],
  ["ATTACH DATABASE 'x' AS y", ['sqlite'], 'notAllowed'],
  ["SELECT load_extension('x')", ['sqlite'], 'notAllowed'],
  ['SET default_transaction_read_only = off', PG, 'disablesReadOnly'],
  ['SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE', PG, 'disablesReadOnly'],
  ['RESET ALL', PG, 'disablesReadOnly'],
  ["SELECT set_config('default_transaction_read_only', 'off', false)", PG, 'disablesReadOnly'],
  ['SET SESSION TRANSACTION READ WRITE', MY, 'disablesReadOnly'],
  // A client character set whose multi-byte characters can end in 0x5C (`\`) breaks the escaping of quotes, in every
  // form that sets it: NAMES, CHARACTER SET, CHARSET and the variables, quoted or not, in any case, in any assignment.
  ['SET NAMES gbk', MY, 'unsafeCharset'],
  ["SET NAMES 'sjis'", MY, 'unsafeCharset'],
  ['SET NAMES `big5`', MY, 'unsafeCharset'],
  ['SET NAMES "cp932"', MY, 'unsafeCharset'],
  ['set names Gb18030', MY, 'unsafeCharset'],
  ['SET /* x */ NAMES /* y */ gbk', MY, 'unsafeCharset'],
  ['SET NAMES gbk COLLATE gbk_bin', MY, 'unsafeCharset'],
  ['SET NAMES utf8mb4 COLLATE gbk_bin', MY, 'unsafeCharset'],
  ['SET CHARACTER SET gbk', MY, 'unsafeCharset'],
  ["SET CHARSET 'sjis'", MY, 'unsafeCharset'],
  ['SET character_set_client = gbk', MY, 'unsafeCharset'],
  ["SET SESSION character_set_connection = 'big5'", MY, 'unsafeCharset'],
  ['SET LOCAL character_set_results = cp932', MY, 'unsafeCharset'],
  ['SET @@session.character_set_client = gbk', MY, 'unsafeCharset'],
  ['SET @@character_set_client = GBK', MY, 'unsafeCharset'],
  ['SET @@local.character_set_client := sjis', MY, 'unsafeCharset'],
  ['SET @@`session`.`character_set_client` = gbk', MY, 'unsafeCharset'],
  ['SET @@session.`character_set_client` = gbk', MY, 'unsafeCharset'],
  ['SET `Character_Set_Client` = gbk', MY, 'unsafeCharset'],
  ['SET "character_set_client" = gbk', MY, 'unsafeCharset'],
  ['SET collation_connection = gbk_chinese_ci', MY, 'unsafeCharset'],
  ['SET @x = 1, NAMES gbk', MY, 'unsafeCharset'],
  ["SET sql_mode = 'ANSI', character_set_client = gbk", MY, 'unsafeCharset'],
  // A value the rule can't read as a name could be any character set: the server's default, a variable, a number
  // (a collation id), a hex or introduced string, or an expression.
  ['SET NAMES DEFAULT', MY, 'unsafeCharset'],
  ['SET CHARACTER SET DEFAULT', MY, 'unsafeCharset'],
  ['SET character_set_client = DEFAULT', MY, 'unsafeCharset'],
  ['SET character_set_client = @cs', MY, 'unsafeCharset'],
  ['SET character_set_client = @@character_set_server', MY, 'unsafeCharset'],
  ['SET character_set_client = 28', MY, 'unsafeCharset'],
  ['SET collation_connection = 28', MY, 'unsafeCharset'],
  ["SET character_set_client = X'67626b'", MY, 'unsafeCharset'],
  ['SET character_set_client = 0x67626b', MY, 'unsafeCharset'],
  ["SET character_set_client = _latin1'gbk'", MY, 'unsafeCharset'],
  ["SET character_set_client = 'gb' 'k'", MY, 'unsafeCharset'],
  ["SET character_set_client = CONCAT('g', 'bk')", MY, 'unsafeCharset'],
  ["SET NAMES X'67626b'", MY, 'unsafeCharset'],
  ["SET NAMES N'gbk'", MY, 'unsafeCharset'],
  ['PRAGMA query_only = OFF', ['sqlite'], 'disablesReadOnly'],
  // A server runs an executable comment's content or skips it by its version: what the rule reads isn't what runs,
  // so it's refused outright.
  [
    '/*M!999999 SELECT 1 */ SET STATEMENT max_statement_time=1 FOR DELETE FROM t',
    ['mariadb'],
    'executableComment',
  ],
  ['/*!99999 SELECT 1 */ SET GLOBAL max_connections=1', MY, 'executableComment'],
  ['/*!99999 SELECT 1 */ SET autocommit=0', MY, 'executableComment'],
  ['/*!99999 SELECT 1 */ USE other', MY, 'executableComment'],
  ['/*M!999999 SELECT 1 */ SET STATEMENT tx_read_only=0 FOR DELETE FROM t', ['mariadb'], 'executableComment'],
  [
    '/*M!999999 SELECT 1 */ SET STATEMENT `tx_read_only`=0 FOR DELETE FROM t',
    ['mariadb'],
    'executableComment',
  ],
  ['/*!40101 SET NAMES utf8mb4 */', MY, 'executableComment'],
  ['/*! SELECT 1 */', MY, 'executableComment'],
  ['SELECT 1 /*!99999 , 2 */', MY, 'executableComment'],
  // `/*M!` is MariaDB's, refused on MySQL too (a MySQL connection can reach a MariaDB server), in any case.
  ['SELECT 1 /*M!999999 , 2 */', MY, 'executableComment'],
  ['SELECT 1 /*m!999999 , 2 */', MY, 'executableComment'],
  // A comment before a statement isn't part of it, so it never reaches the server; on MySQL `/*M!` is one, and the
  // statement after it is what's checked.
  ['/*M!999999 SELECT 1 */ SET STATEMENT max_statement_time=1 FOR DELETE FROM t', ['mysql'], 'notAllowed'],
  // A quoted setting name is read too (security review of #438), and turning read-only off outranks the refusal.
  ['/*M!999999 SELECT 1 */ SET STATEMENT `tx_read_only`=0 FOR DELETE FROM t', ['mysql'], 'disablesReadOnly'],
];

const rows = <T extends [string, Engine[], ...unknown[]]>(table: T[]) =>
  table.flatMap((row) => row[1].map((engine) => [engine, ...row] as [Engine, ...T]));

describe('startupProblems', () => {
  it.each(rows(ALLOWED))('%s allows %s', (engine, sql) => {
    expect(startupProblems(sql, engine)).toEqual([]);
  });

  it.each(rows(REFUSED))('%s refuses %s as %s-class', (engine, sql, _engines, reason) => {
    const problems = startupProblems(sql, engine);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ statement: 1, reason });
  });

  it('refuses an executable comment ahead of every other reason', () => {
    for (const engine of MY)
      expect(
        startupProblems('SELECT 1;\n/*!99999 SELECT 1 */ SET SESSION TRANSACTION READ WRITE', engine),
      ).toEqual([{ statement: 2, reason: 'executableComment', kind: expect.any(String) as unknown }]);
  });

  // The server, not the tool, decides whether `\` escapes a quote (MySQL's NO_BACKSLASH_ESCAPES, Postgres's
  // standard_conforming_strings), so where a string or a statement ends can't be known: refused anywhere, outright.
  const BACKSLASH: [string, Engine[]][] = [
    ["SET @x = '\\', GLOBAL max_connections = 1 -- '", MY],
    ["SET sql_mode = 'NO_BACKSLASH_ESCAPES'; SET @x = '\\', GLOBAL max_connections = 1 -- '", MY],
    ["SELECT '\\'' , set_config('default_transaction_read_only','off',false) --'", PG],
    ["SELECT E'a\\nb'", PG],
    ["SELECT 'C:\\temp'", [...PG, ...MY]],
    ['SELECT 1 /* C:\\temp */', [...PG, ...MY]],
    ['SELECT 1 -- C:\\temp', [...PG, ...MY]],
    ['-- C:\\temp\nSELECT 1', [...PG, ...MY]],
  ];

  it.each(rows(BACKSLASH))('%s refuses a backslash anywhere: %s', (engine, sql) => {
    expect(startupProblems(sql, engine)).toContainEqual({ statement: null, reason: 'backslash', kind: null });
  });

  it('refuses the hidden SET GLOBAL and set_config as backslashes, whatever the statements read as', () => {
    for (const engine of MY)
      expect(startupProblems("SET @x = '\\', GLOBAL max_connections = 1 -- '", engine)).toEqual([
        { statement: null, reason: 'backslash', kind: null },
      ]);
    expect(
      startupProblems(
        "SELECT '\\'' , set_config('default_transaction_read_only','off',false) --'",
        'postgres',
      ),
    ).toEqual([{ statement: null, reason: 'backslash', kind: null }]);
  });

  it('allows a backslash on SQLite, where it never escapes', () => {
    expect(startupProblems("SELECT 'C:\\temp' /* a\\b */", 'sqlite')).toEqual([]);
  });

  it('has no problems for empty, whitespace or comment-only text', () => {
    for (const sql of ['', '  \n ', '-- nothing', '/* a */ ;;'])
      expect(startupProblems(sql, 'postgres')).toEqual([]);
  });

  it('numbers statements from 1 and reports the classified kind', () => {
    expect(startupProblems('SET ROLE a;\nINSERT INTO t VALUES (1);\nSELECT 1;\nBEGIN', 'postgres')).toEqual([
      { statement: 2, reason: 'notAllowed', kind: 'write' },
      { statement: 4, reason: 'notAllowed', kind: 'transaction' },
    ]);
  });

  it('refuses a double-quoted autocommit after a statement that turns ANSI_QUOTES on', () => {
    for (const engine of MY)
      expect(startupProblems(`SET sql_mode = 'ANSI_QUOTES'; SET "autocommit" = 0`, engine)).toEqual([
        { statement: 2, reason: 'notAllowed', kind: 'session' },
      ]);
  });

  it('reports every problem of a statement-level kind', () => {
    expect(startupProblems('USE shop', 'mysql')).toEqual([
      { statement: 1, reason: 'switchesDatabase', kind: 'session' },
    ]);
  });

  it('refuses text over 10,000 characters as one whole-text problem', () => {
    const fits = `SELECT '${'a'.repeat(9_990)}'`;
    expect(fits.length).toBeLessThanOrEqual(10_000);
    expect(startupProblems(fits, 'postgres')).toEqual([]);
    const sql = `SELECT '${'a'.repeat(10_000)}'`;
    expect(startupProblems(sql, 'postgres')).toEqual([{ statement: null, reason: 'tooLong', kind: null }]);
  });

  it('refuses more than 20 statements as one whole-text problem', () => {
    expect(STARTUP_SQL_MAX_STATEMENTS).toBe(20);
    expect(startupProblems(Array(20).fill('SELECT 1').join(';'), 'postgres')).toEqual([]);
    expect(startupProblems(Array(21).fill('SELECT 1').join(';'), 'postgres')).toEqual([
      { statement: null, reason: 'tooManyStatements', kind: null },
    ]);
  });
});

// The word rules read both readings of an executable comment (its content as code, and as a comment, as a server
// older than its version does), so relaxing the outright refusal can't let through what one reading hides.
describe('engineRefusal', () => {
  const HIDDEN: [string, Engine[], StartupProblemReason][] = [
    ['/*!99999 SELECT 1 */ SET GLOBAL max_connections=1', MY, 'changesServer'],
    ['/*!99999 SELECT 1 */ SET autocommit=0', MY, 'notAllowed'],
    ['/*!99999 SELECT 1 */ USE other', MY, 'switchesDatabase'],
    [
      '/*M!999999 SELECT 1 */ SET STATEMENT max_statement_time=1 FOR DELETE FROM t',
      ['mariadb'],
      'notAllowed',
    ],
    ['/*M!999999 SELECT 1 */ SET STATEMENT `tx_read_only`=0 FOR DELETE FROM t', ['mariadb'], 'notAllowed'],
    ['/*!99999 USE other */ SELECT 1', MY, 'switchesDatabase'],
    ['/*!99999 SELECT 1 */ SET NAMES gbk', MY, 'unsafeCharset'],
  ];

  it.each(rows(HIDDEN))('%s refuses %s', (engine, sql, _engines, reason) => {
    expect(engineRefusal(sql, engine)).toBe(reason);
  });

  it('refuses nothing a session statement or a read does in either reading', () => {
    for (const engine of MY)
      expect(engineRefusal('/*!99999 SELECT 1 */ SET NAMES utf8mb4', engine)).toBeNull();
  });
});

// The character sets mysql's own escaping flags as dangerous: a multi-byte character can end in 0x5C (`\`).
describe('breaksEscaping', () => {
  it('names them and their collations, in any case', () => {
    for (const name of [
      'gbk',
      'SJIS',
      'cp932',
      'Big5',
      'gb18030',
      'gbk_chinese_ci',
      'SJIS_BIN',
      'gb18030_unicode_520_ci',
    ])
      expect(breaksEscaping(name)).toBe(true);
  });

  it('leaves every other character set and collation alone', () => {
    for (const name of [
      'utf8mb4',
      'UTF8MB4_GENERAL_CI',
      'latin1',
      'binary',
      'gb2312',
      'ujis',
      'eucjpms',
      'euckr',
      'gbkx',
    ])
      expect(breaksEscaping(name)).toBe(false);
  });
});
