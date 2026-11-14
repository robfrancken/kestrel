import { describe, expect, it } from 'vitest';

import { failingSqlPosition } from '../failing-sql';

// Hand-off #2 (query-lens design amendment 5): where a failing statement went wrong, read from the messages Laravel's
// QueryException gives for each driver, with Laravel's `(Connection: …, SQL: …)` tail on the end.

/**
 * A Postgres error as PDO reports it: libpq's `LINE n:` with that line as Postgres received it (`$k` parameters, `...`
 * where it cut the line), then a caret under the `column`-th character of `shown`.
 */
const pgsql = (line: number, shown: string, column: number): string =>
  `SQLSTATE[42703]: Undefined column: 7 ERROR:  column "colx" does not exist\nLINE ${line}: ${shown}\n` +
  `${' '.repeat(`LINE ${line}: `.length + column)}^ (Connection: pgsql, SQL: …)`;

/** A MySQL or MariaDB syntax error, as PDO reports it. */
const syntax = (near: string, line: number): string =>
  'SQLSTATE[42000]: Syntax error or access violation: 1064 You have an error in your SQL syntax; check the manual ' +
  `that corresponds to your MySQL server version for the right syntax to use near '${near}' at line ${line} ` +
  '(Connection: mysql, SQL: …)';

describe('failingSqlPosition on Postgres', () => {
  it('maps a caret on line 1 to its offset', () => {
    const message =
      'SQLSTATE[42P01]: Undefined table: 7 ERROR:  relation "missing_table" does not exist\n' +
      'LINE 1: select * from missing_table where id = $1\n' +
      `${' '.repeat(22)}^ (Connection: pgsql, SQL: select * from missing_table where id = 5)`;
    const sql = 'select * from missing_table where id = ?';
    expect(failingSqlPosition({ message, sql, driver: 'pgsql' })).toBe(14);
  });

  it.each([
    [
      'after $2',
      'select * from t where a = ? and b = ? and colx = 1',
      1,
      'select * from t where a = $1 and b = $2 and colx = 1',
    ],
    [
      'on line 2, numbering the placeholders on from line 1',
      'select * from users where id = ?\nand role = ? and colx = ?',
      2,
      'and role = $2 and colx = $3',
    ],
    [
      "past a ? in a string literal, which isn't a placeholder",
      "select * from t where note = '?' and a = ? and colx = 1",
      1,
      "select * from t where note = '?' and a = $1 and colx = 1",
    ],
    [
      "past a ? in a comment, which isn't a placeholder",
      'select * from t -- why?\nwhere a = ? and colx = 1',
      2,
      'where a = $1 and colx = 1',
    ],
    [
      'past a ?? escape, which Postgres received as ?',
      "select * from t where data ?? 'k' and a = ? and colx = 1",
      1,
      "select * from t where data ? 'k' and a = $1 and colx = 1",
    ],
    [
      'on a line cut on the left and the right',
      'select id, name, email from users where email = ? and deleted_at is null and colx = ? order by id',
      1,
      '...users where email = $1 and deleted_at is null and colx = $2 ...',
    ],
    [
      'on a line cut on the right',
      'select id, name, email from users where colx = ? and deleted_at is null and status = ? order by id',
      1,
      'select id, name, email from users where colx = $1 and delete...',
    ],
  ])('maps a caret %s', (_name, sql, line, shown) => {
    const message = pgsql(line, shown, shown.indexOf('colx'));
    expect(failingSqlPosition({ message, sql, driver: 'pgsql' })).toBe(sql.indexOf('colx'));
  });

  it('maps a caret inside a $k to its placeholder', () => {
    const shown = 'select * from t where a = $1';
    const message = pgsql(1, shown, shown.indexOf('1'));
    expect(failingSqlPosition({ message, sql: 'select * from t where a = ?', driver: 'pgsql' })).toBe(26);
  });

  it('maps a caret at the end of the line to the end of the line', () => {
    const shown = 'select * from';
    expect(failingSqlPosition({ message: pgsql(1, shown, shown.length), sql: shown, driver: 'pgsql' })).toBe(
      13,
    );
  });

  it.each([
    [
      "a LINE text that isn't the statement's line",
      'select * from t where b = ?',
      1,
      'select * from t where a = $1',
      22,
    ],
    ['a line the statement does not have', 'select * from t', 2, 'select * from t', 0],
    ['a caret past the end of the line', 'select * from t', 1, 'select * from t', 16],
  ])('gives null for %s', (_name, sql, line, shown, column) => {
    expect(failingSqlPosition({ message: pgsql(line, shown, column), sql, driver: 'pgsql' })).toBeNull();
  });
});

describe.each(['mysql', 'mariadb'])('failingSqlPosition on %s', (driver) => {
  it.each([
    [
      'a near text with a value where the SQL has ?',
      syntax('form users where id = 5', 1),
      'select * form users where id = ?',
      9,
    ],
    [
      'a near text on line 2, not the same words on line 1',
      syntax("name = 'b'", 2),
      'update users set name = ?\nwhere name name = ?',
      37,
    ],
    ['an empty near text, at the end', syntax('', 1), 'select * from users where', 25],
    [
      'a missing table, by its name without the database',
      "SQLSTATE[42S02]: Base table or view not found: 1146 Table 'shop.missing_table' doesn't exist " +
        '(Connection: mysql, SQL: select * from `missing_table` where `id` = 5)',
      'select * from `missing_table` where `id` = ?',
      15,
    ],
    [
      'an unknown column, not in a string literal',
      "SQLSTATE[42S22]: Column not found: 1054 Unknown column 'emial' in 'where clause' " +
        "(Connection: mysql, SQL: select 'emial' as label from `users` where `emial` = a@b.test)",
      "select 'emial' as label from `users` where `emial` = ?",
      44,
    ],
  ])('finds %s', (_name, message, sql, offset) => {
    expect(failingSqlPosition({ message, sql, driver })).toBe(offset);
  });

  it.each([
    ['a near text the statement does not have', syntax('nothing like it', 1), 'select * from users'],
    ['a near text only before its line', syntax('users', 2), 'select * from users\nwhere id = ?'],
    ['a line the statement does not have', syntax('users', 3), 'select * from users'],
    [
      'an unknown column the statement does not name',
      "SQLSTATE[42S22]: Column not found: 1054 Unknown column 'emial' in 'field list' (Connection: mysql, SQL: …)",
      "select 'emial' from `users`",
    ],
  ])('gives null for %s', (_name, message, sql) => {
    expect(failingSqlPosition({ message, sql, driver })).toBeNull();
  });
});

describe('failingSqlPosition on SQLite', () => {
  it.each([
    [
      'a syntax error, by its token',
      'SQLSTATE[HY000]: General error: 1 near "form": syntax error',
      'select * form users where id = ?',
      9,
    ],
    [
      'a syntax error token on a word boundary',
      'SQLSTATE[HY000]: General error: 1 near "from": syntax error',
      'select platform, from users',
      17,
    ],
    [
      'a missing table',
      'SQLSTATE[HY000]: General error: 1 no such table: missing_table',
      'select * from missing_table where id = ?',
      14,
    ],
    [
      'a missing table, by its name without the schema',
      'SQLSTATE[HY000]: General error: 1 no such table: main.missing_table',
      'select * from "main"."missing_table"',
      22,
    ],
    [
      'an unknown column, not in a string literal',
      'SQLSTATE[HY000]: General error: 1 no such column: emial',
      "select 'emial' from users where emial = ?",
      32,
    ],
  ])('finds %s', (_name, message, sql, offset) => {
    const tail = ' (Connection: sqlite, SQL: …)';
    expect(failingSqlPosition({ message: message + tail, sql, driver: 'sqlite' })).toBe(offset);
  });

  it.each([
    ['a token the statement does not have', 'SQLSTATE[HY000]: General error: 1 near "form": syntax error'],
    ['a column the statement does not name', 'SQLSTATE[HY000]: General error: 1 no such column: emial'],
  ])('gives null for %s', (_name, message) => {
    expect(failingSqlPosition({ message, sql: 'select * from information', driver: 'sqlite' })).toBeNull();
  });
});

describe('failingSqlPosition on anything else', () => {
  it.each([
    [
      'pgsql',
      'SQLSTATE[23505]: Unique violation: 7 ERROR:  duplicate key value violates unique constraint "users_email_unique"\n' +
        'DETAIL:  Key (email)=(a@b.test) already exists. (Connection: pgsql, SQL: …)',
    ],
    [
      'mysql',
      "SQLSTATE[23000]: Integrity constraint violation: 1062 Duplicate entry 'a@b.test' for key " +
        "'users.users_email_unique' (Connection: mysql, SQL: …)",
    ],
    [
      'sqlite',
      'SQLSTATE[23000]: Integrity constraint violation: 19 UNIQUE constraint failed: users.email ' +
        '(Connection: sqlite, SQL: …)',
    ],
    ['mysql', ''],
  ])('gives null for a %s message that names no place', (driver, message) => {
    expect(failingSqlPosition({ message, sql: 'insert into users (email) values (?)', driver })).toBeNull();
  });

  it.each(['sqlsrv', 'clickhouse', undefined])('gives null for the %s driver', (driver) => {
    const message = syntax('form users', 1);
    expect(failingSqlPosition({ message, sql: 'select * form users', driver })).toBeNull();
  });

  it.each([
    [
      'mysql',
      "SQLSTATE[22001]: String data, right truncated: 1406 Data too long for column 'name' at row 1 " +
        "(Connection: mysql, SQL: insert into users (name) values (it is near 'users' at line 1))",
    ],
    [
      'sqlite',
      'SQLSTATE[HY000]: General error: 5 database is locked ' +
        '(Connection: sqlite, SQL: insert into users (name) values (near "users": syntax error))',
    ],
  ])("isn't fooled by the place names in Laravel's tail on %s", (driver, message) => {
    expect(failingSqlPosition({ message, sql: 'insert into users (name) values (?)', driver })).toBeNull();
  });
});

// The #94 security review: the message is the run's own text, so a hostile one can't freeze the window, and nothing in
// Laravel 9's ` (SQL: …)` tail, which holds the values, can move the marker.
describe('failingSqlPosition on hostile messages', () => {
  const sql = 'select * form users where id = ?';
  const hostile = (piece: string): string => piece.repeat(Math.ceil(320_000 / piece.length));

  it.each([
    ['mysql', " near '"],
    ['mysql', " near 'x' at line "],
    ['sqlite', 'near "'],
    ['sqlite', 'near "x'],
    ['pgsql', 'LINE 1: '],
  ])('reads a 320 KB %s message made of %j in under 50 ms', (driver, piece) => {
    const message = hostile(piece);
    let best = Infinity;
    for (let attempt = 0; attempt < 3; attempt++) {
      const start = performance.now();
      failingSqlPosition({ message, sql, driver });
      best = Math.min(best, performance.now() - start);
    }
    expect(best).toBeLessThan(50);
  });

  it('ignores a place in Laravel 9’s (SQL: …) tail, whose values the code chose', () => {
    const message =
      "SQLSTATE[42000]: Syntax error or access violation: 1064 You have an error in your SQL syntax; check the manual that corresponds to your MySQL server version for the right syntax to use near 'form users where id = ?' at line 1 " +
      "(SQL: select * form users where id = 'x'' near ''users where' at line 9')";
    expect(failingSqlPosition({ message, sql, driver: 'mysql' })).toBe(9);
    const sqlite =
      'SQLSTATE[HY000]: General error: 1 no such table: missing_table ' +
      '(SQL: select * from missing_table where id = \'near "where": syntax error\')';
    expect(
      failingSqlPosition({
        message: sqlite,
        sql: 'select * from missing_table where id = ?',
        driver: 'sqlite',
      }),
    ).toBe(14);
  });

  it('reads only the start of a very long message', () => {
    const message = `${'x'.repeat(5000)} near 'form users' at line 1`;
    expect(failingSqlPosition({ message, sql, driver: 'mysql' })).toBeNull();
  });
});
