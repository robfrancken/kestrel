import { describe, expect, it } from 'vitest';

import { assertReadOnlyAllowed } from '../src/read-only';
import { column, fakeTds, run, serverError, session } from './support';

// WP 5.3 plan §2.12 (Q8) and Review Focus 2: a read-only session refuses anything but reads before sending, and runs
// what it lets through inside a transaction it rolls back.

const BEGIN = 'BEGIN TRANSACTION';
const ROLLBACK = 'IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION';

describe('assertReadOnlyAllowed', () => {
  it('refuses writes, ddl and anything unknown', () => {
    for (const sql of [
      'SELECT 1 DELETE FROM t',
      'IF 1 = 1 DROP TABLE t',
      'WITH c AS (SELECT 1 a) DELETE FROM t',
      "EXEC('DELETE FROM t')",
      "sp_who2; xp_cmdshell 'dir'",
      'UPDATE t SET a = 1 WHERE id = 1',
      'SELECT 0xUPDATE t SET a = 1',
      "SELECT 1; EXPLAIN: EXECUTE xp_cmdshell 'whoami'",
      'SET @x = NEXT VALUE FOR s',
    ])
      expect(() => assertReadOnlyAllowed(sql), sql).toThrow(
        expect.objectContaining({ code: 'READ_ONLY_VIOLATION' }),
      );
  });

  it('refuses a transaction statement inside a batch: it would end the rollback wrap', () => {
    for (const sql of [
      'SELECT 1 COMMIT',
      'BEGIN TRAN SELECT 1',
      'SELECT 1; ROLLBACK',
      'SET NOCOUNT ON COMMIT',
    ])
      expect(() => assertReadOnlyAllowed(sql), sql).toThrow(
        expect.objectContaining({ code: 'READ_ONLY_VIOLATION' }),
      );
  });

  it('lets reads, settings and transaction control through, and says which is transaction control', () => {
    for (const sql of ['SELECT 1', 'EXEC sp_who2', 'SET NOCOUNT ON', 'USE x', 'IF 1 = 1 BEGIN SELECT 1 END'])
      expect(assertReadOnlyAllowed(sql), sql).toBe('wrap');
    for (const sql of ['BEGIN TRANSACTION', 'BEGIN TRAN', 'COMMIT', 'ROLLBACK', 'SAVE TRANSACTION a'])
      expect(assertReadOnlyAllowed(sql), sql).toBe('transaction');
  });
});

describe('a read-only session', () => {
  it('sends nothing it refuses', async () => {
    const port = fakeTds();
    await expect(run(session(port, { readOnly: true }), 'SELECT 1 DELETE FROM t')).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    expect(port.sent).toEqual([]);
  });

  it('runs a read between BEGIN TRANSACTION and a rollback, hidden from transactionState', async () => {
    const port = fakeTds((sql) => {
      if (sql === BEGIN) return { inTransaction: true };
      if (sql === ROLLBACK) return { inTransaction: false };
      return { events: [{ columns: [column('n', 'Int')] }, { row: [1] }] };
    });
    const target = session(port, { readOnly: true });
    const states: string[] = [];
    await run(target, 'SELECT @@TRANCOUNT', {
      onRows: () => {
        states.push(target.transactionState());
        return Promise.resolve();
      },
    });
    expect(port.sent.map((s) => s.sql)).toEqual([BEGIN, 'SELECT @@TRANCOUNT', ROLLBACK]);
    expect(states).toEqual(['idle']);
    expect(target.transactionState()).toBe('idle');
  });

  it('rolls back after a server error and after a cancel too', async () => {
    const failing = fakeTds((sql) =>
      sql === 'SELECT nope' ? { error: serverError(207, 'Invalid column') } : undefined,
    );
    await expect(run(session(failing, { readOnly: true }), 'SELECT nope')).rejects.toMatchObject({
      engineCode: '207',
    });
    expect(failing.sent.map((s) => s.sql)).toEqual([BEGIN, 'SELECT nope', ROLLBACK]);

    const hanging = fakeTds((sql) => (sql === 'SELECT 1' ? { hang: true } : undefined));
    const controller = new AbortController();
    const running = run(session(hanging, { readOnly: true }), 'SELECT 1', { signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(hanging.sent.map((s) => s.sql)).toEqual([BEGIN, 'SELECT 1', ROLLBACK]);
  });

  it('marks itself dead when the rollback fails', async () => {
    const port = fakeTds((sql) => (sql === ROLLBACK ? { error: serverError(0, 'lost') } : undefined));
    const target = session(port, { readOnly: true });
    await run(target, 'SELECT 1');
    expect(target.isAlive()).toBe(false);
  });

  it("runs transaction control as it is, and rolls batches inside the user's transaction back to a savepoint", async () => {
    const port = fakeTds((sql) => {
      if (sql === BEGIN) return { inTransaction: true };
      if (sql === 'COMMIT' || sql === 'ROLLBACK') return { inTransaction: false };
      return undefined;
    });
    const target = session(port, { readOnly: true });
    await run(target, 'BEGIN');
    expect(target.transactionState()).toBe('active');
    await run(target, 'SELECT 1');
    await run(target, 'COMMIT');
    await run(target, 'ROLLBACK');
    expect(port.sent.map((s) => s.sql)).toEqual([
      BEGIN,
      'SAVE TRANSACTION __suite_ro',
      'SELECT 1',
      'IF XACT_STATE() = 1 ROLLBACK TRANSACTION __suite_ro ELSE IF XACT_STATE() = -1 ROLLBACK TRANSACTION',
      'COMMIT',
      'ROLLBACK',
    ]);
  });

  it('runs a plan-only EXPLAIN without the wrap: nothing in it runs', async () => {
    const port = fakeTds();
    await run(session(port, { readOnly: true }), 'EXPLAIN DELETE FROM t');
    expect(port.sent.map((s) => s.sql)).toEqual([
      'SET SHOWPLAN_XML ON',
      'DELETE FROM t',
      'SET SHOWPLAN_XML OFF',
    ]);
  });
});
