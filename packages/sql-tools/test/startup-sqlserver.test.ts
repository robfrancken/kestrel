import { describe, expect, it } from 'vitest';

import { startupProblems, STARTUP_SQL_MAX_STATEMENTS } from '../src';

// WP 5.3 PR 2 (§2.12, §2.18): the startup rule on SQL Server, where one batch holds many statements.

describe('startup SQL on sqlserver', () => {
  it('allows session settings and reads, in one batch or several', () => {
    for (const sql of [
      'SET DATEFORMAT ymd',
      'SET NOCOUNT ON\nSET LANGUAGE British\nSELECT 1',
      'SET XACT_ABORT ON;\nGO\nSET ANSI_WARNINGS ON;',
    ])
      expect(startupProblems(sql, 'sqlserver'), sql).toEqual([]);
  });

  it('refuses USE anywhere in a batch: the connection picks the database', () => {
    expect(startupProblems('USE other', 'sqlserver')).toEqual([
      { statement: 1, reason: 'switchesDatabase', kind: 'session' },
    ]);
    expect(startupProblems('SET NOCOUNT ON\nUSE other', 'sqlserver')).toEqual([
      { statement: 1, reason: 'switchesDatabase', kind: 'session' },
    ]);
  });

  it('refuses a write hidden in a batch of settings', () => {
    expect(startupProblems('SET NOCOUNT ON DELETE FROM t', 'sqlserver')).toEqual([
      { statement: 1, reason: 'notAllowed', kind: 'write' },
    ]);
  });

  it('refuses what an EXPLAIN label or a glued keyword hides (review of #431)', () => {
    for (const sql of [
      "SET DATEFORMAT ymd; EXPLAIN: EXECUTE xp_cmdshell 'x'",
      'SET CONTEXT_INFO 0xUPDATE t SET a = 1',
    ])
      expect(startupProblems(sql, 'sqlserver'), sql).not.toEqual([]);
  });

  it('counts the statements inside a batch against the limit', () => {
    const sql = 'SET NOCOUNT ON\n'.repeat(STARTUP_SQL_MAX_STATEMENTS + 1);
    expect(startupProblems(sql, 'sqlserver')).toEqual([
      { statement: null, reason: 'tooManyStatements', kind: null },
    ]);
    expect(startupProblems('SET NOCOUNT ON\n'.repeat(STARTUP_SQL_MAX_STATEMENTS), 'sqlserver')).toEqual([]);
  });
});
