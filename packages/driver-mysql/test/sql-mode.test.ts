import { describe, expect, it } from 'vitest';

import { maySetSqlMode } from '../src/execute';

// Which statements make the session read its server facts again (ROB-96): the dialect escapes literals for the
// session's NO_BACKSLASH_ESCAPES, so it must follow a statement that changes sql_mode, startup SQL included.
describe('maySetSqlMode', () => {
  it.each([
    "SET SESSION sql_mode = 'STRICT_ALL_TABLES'",
    "set sql_mode = ''",
    "SET @@SESSION.SQL_MODE = CONCAT(@@SESSION.sql_mode, ',NO_BACKSLASH_ESCAPES')",
    "SET @@sql_mode := 'ANSI'",
    "SET `sql_mode` = 'ANSI'",
    "SET time_zone = '+00:00', sql_mode = ''",
    "PREPARE s FROM 'SET sql_mode = ''''' ",
    'EXECUTE s',
    "EXECUTE IMMEDIATE CONCAT('SET sql', '_mode = ''''')",
    'BEGIN NOT ATOMIC EXECUTE IMMEDIATE @s; END',
  ])('re-reads after %s', (sql) => {
    expect(maySetSqlMode(sql)).toBe(true);
  });

  it.each([
    'SELECT 1',
    "SET time_zone = '+00:00'",
    'SET SESSION TRANSACTION READ ONLY',
    'INSERT INTO sql_modes (a) VALUES (1)',
    'SELECT executed FROM jobs',
  ])('does not re-read after %s', (sql) => {
    expect(maySetSqlMode(sql)).toBe(false);
  });
});
