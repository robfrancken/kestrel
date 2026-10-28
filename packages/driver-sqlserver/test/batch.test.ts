import { describe, expect, it } from 'vitest';

import { prepareBatch } from '../src/batch';

// WP 5.3 plan §2.5: what a session does with a statement before sending it.

const refusal = (sql: string) => {
  try {
    prepareBatch(sql);
  } catch (error) {
    return error;
  }
  throw new Error('prepareBatch accepted it');
};

describe('prepareBatch', () => {
  it("translates the core's transaction control, none of which is T-SQL", () => {
    expect(prepareBatch('BEGIN')).toEqual({ run: 'BEGIN TRANSACTION' });
    expect(prepareBatch(' begin; ')).toEqual({ run: 'BEGIN TRANSACTION' });
    expect(prepareBatch('SAVEPOINT suite_sp_1')).toEqual({ run: 'SAVE TRANSACTION suite_sp_1' });
    expect(prepareBatch('rollback to savepoint a;')).toEqual({ run: 'ROLLBACK TRANSACTION a' });
    expect(prepareBatch('RELEASE SAVEPOINT a')).toEqual({ noop: 'RELEASE' });
  });

  it('leaves everything else as it is', () => {
    for (const sql of [
      'ROLLBACK TO SAVEPOINT a; DELETE x',
      `SAVEPOINT ${'a'.repeat(33)}`,
      'SAVEPOINT [a]',
      'BEGIN TRANSACTION',
      'BEGIN TRY SELECT 1 END TRY BEGIN CATCH END CATCH',
      'COMMIT',
      'ROLLBACK',
      'SELECT 1',
    ])
      expect(prepareBatch(sql), sql).toEqual({ run: sql });
  });

  it('runs a leading EXPLAIN plan-only, and nothing else', () => {
    expect(prepareBatch('EXPLAIN SELECT 1 DELETE FROM t')).toEqual({ explain: 'SELECT 1 DELETE FROM t' });
    for (const sql of [
      "SELECT 'EXPLAIN SELECT 1'",
      "SELECT 1; EXPLAIN: EXECUTE xp_cmdshell 'x'",
      'EXPLAIN ANALYZE SELECT 1',
    ])
      expect(prepareBatch(sql), sql).toEqual({ run: sql });
  });

  it('refuses GO with a count', () => {
    for (const sql of ['GO 5', 'go 2 -- twice'])
      expect(refusal(sql)).toMatchObject({
        code: 'QUERY_ERROR',
        message: "GO with a count repeats a batch, which isn't supported.",
        hint: 'Use a WHILE loop.',
      });
  });

  it('refuses a batch over 64 MB before sending it', () => {
    expect(refusal(`SELECT 1 --${'x'.repeat(32 * 1024 * 1024)}`)).toMatchObject({
      code: 'QUERY_ERROR',
      message: 'This batch is too large to send at once.',
      hint: 'Put GO lines between its statements.',
    });
  });
});
