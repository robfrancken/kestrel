import { describe, expect, it } from 'vitest';

import {
  startupProblems,
  STARTUP_SQL_MAX_STATEMENTS,
  type SqlDialect,
  type StartupProblemReason,
} from '../index';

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
  ['/*!40101 SET autocommit = 0 */', MY, 'notAllowed'],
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
  ['PRAGMA query_only = OFF', ['sqlite'], 'disablesReadOnly'],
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
