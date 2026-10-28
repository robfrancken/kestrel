import { describe, expect, it } from 'vitest';

import { cancelSqlserver } from '../src/cancel';
import { assertReadOnlyAllowed } from '../src/read-only';
import { fakeTds, run, serverError, session } from './support';

// The security review of #436, items 1 and 2: the read-only layer holds inside the user's own transaction, against
// settings that stop the server running it, and a rollback that can't run closes the connection, which makes the
// server roll back and free the locks.

const BEGIN = 'BEGIN TRANSACTION';
const ROLLBACK = 'IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION';
const SAVE = 'SAVE TRANSACTION __suite_ro';
const UNDO =
  'IF XACT_STATE() = 1 ROLLBACK TRANSACTION __suite_ro ELSE IF XACT_STATE() = -1 ROLLBACK TRANSACTION';

describe('assertReadOnlyAllowed', () => {
  it('refuses the settings that stop the server running the rollback wrap', () => {
    for (const sql of [
      'SET NOEXEC ON',
      'SET PARSEONLY ON',
      'SET FMTONLY ON',
      'SET SHOWPLAN_XML ON',
      'SET SHOWPLAN_ALL ON',
      'set /* plan */ showplan_text on',
      'SELECT 1 SET NOEXEC ON',
    ])
      expect(() => assertReadOnlyAllowed(sql), sql).toThrow(
        expect.objectContaining({ code: 'READ_ONLY_VIOLATION' }),
      );
    expect(assertReadOnlyAllowed('SET STATISTICS XML ON')).toBe('wrap');
    expect(assertReadOnlyAllowed('SET NOCOUNT ON')).toBe('wrap');
  });
});

describe("a read-only session inside the user's own transaction", () => {
  it('rolls each batch back to a savepoint, so a later COMMIT commits nothing', async () => {
    const port = fakeTds((sql) => {
      if (sql === BEGIN) return { inTransaction: true };
      if (sql === 'COMMIT') return { inTransaction: false };
      return undefined;
    });
    const target = session(port, { readOnly: true });
    await run(target, 'BEGIN');
    // A write the classifier can't see: a function that writes through a loopback linked server.
    await run(target, 'SELECT dbo.writes_through_loopback()');
    await run(target, 'COMMIT');
    expect(port.sent.map((s) => s.sql)).toEqual([
      BEGIN,
      SAVE,
      'SELECT dbo.writes_through_loopback()',
      UNDO,
      'COMMIT',
    ]);
    expect(target.transactionState()).toBe('idle');
  });

  it('runs nothing when the savepoint fails, as in a distributed transaction', async () => {
    const port = fakeTds((sql) => {
      if (sql === 'BEGIN DISTRIBUTED TRANSACTION') return { inTransaction: true };
      if (sql === SAVE)
        return { error: serverError(627, 'Cannot use SAVE TRANSACTION within a distributed transaction.') };
      return undefined;
    });
    const target = session(port, { readOnly: true });
    await run(target, 'BEGIN DISTRIBUTED TRANSACTION');
    await expect(run(target, 'SELECT 1')).rejects.toMatchObject({ engineCode: '627' });
    expect(port.sent.map((s) => s.sql)).toEqual(['BEGIN DISTRIBUTED TRANSACTION', SAVE]);
  });

  it('closes the connection when the rollback to the savepoint fails', async () => {
    const port = fakeTds((sql) => {
      if (sql === BEGIN) return { inTransaction: true };
      if (sql === UNDO) return { error: serverError(3931, 'The current transaction cannot be committed.') };
      return undefined;
    });
    const target = session(port, { readOnly: true });
    await run(target, 'BEGIN');
    await run(target, 'SELECT 1');
    expect(port.dead).toBe(true);
    expect(target.isAlive()).toBe(false);
  });
});

describe('a read-only session that cannot reset itself', () => {
  it('closes the connection when the rollback fails', async () => {
    const port = fakeTds((sql) => (sql === ROLLBACK ? { error: serverError(0, 'lost') } : undefined));
    await run(session(port, { readOnly: true }), 'SELECT 1');
    expect(port.dead).toBe(true);
  });

  it('closes the connection when a transaction is still open after the rollback', async () => {
    const port = fakeTds((sql) => (sql === BEGIN ? { inTransaction: true } : undefined));
    const target = session(port, { readOnly: true });
    await run(target, 'SELECT 1');
    expect(port.sent.map((s) => s.sql)).toEqual([BEGIN, 'SELECT 1', ROLLBACK]);
    expect(port.dead).toBe(true);
  });

  it('closes the connection when SHOWPLAN_XML stays on', async () => {
    const port = fakeTds((sql) =>
      sql === 'SET SHOWPLAN_XML OFF' ? { error: serverError(0, 'lost') } : undefined,
    );
    await run(session(port), 'EXPLAIN SELECT 1');
    expect(port.dead).toBe(true);
  });
});

describe('cancel', () => {
  it("acts only on the caller's batch, never on the session's own rollback", async () => {
    const port = fakeTds((sql) => (sql === ROLLBACK ? { endAfterMs: 20 } : undefined));
    const target = session(port, { readOnly: true });
    await cancelSqlserver(target);
    expect(port.cancels).toBe(0);
    const running = run(target, 'SELECT 1');
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(port.sent.at(-1)?.sql).toBe(ROLLBACK);
    await cancelSqlserver(target);
    await running;
    expect(port.cancels).toBe(0);
    expect(target.isAlive()).toBe(true);
  });

  it('sends nothing for a signal aborted before its batch, once the wrap has begun', async () => {
    const controller = new AbortController();
    const port = fakeTds((sql) => (sql === BEGIN ? { endAfterMs: 5 } : undefined));
    const running = run(session(port, { readOnly: true }), 'SELECT 1', { signal: controller.signal });
    controller.abort();
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(port.sent.map((s) => s.sql)).toEqual([BEGIN, ROLLBACK]);
  });
});
