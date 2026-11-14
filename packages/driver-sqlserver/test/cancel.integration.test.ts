import { afterAll, describe, expect, it } from 'vitest';

import { cancelSqlserver } from '../src/cancel';
import { closeAll, connect, SERVER } from './servers';
import { run } from './support';

// WP 5.3 plan Task 3.4 against SQL Server 2022 (MSSQL-5): cancel and the driver's own statement timeout end a running
// batch within a second, and a read-only session rolls back each batch it runs.

afterAll(closeAll);

describe.skipIf(SERVER === null)('cancel and timeout: SQL Server 2022', () => {
  it('cancels a WAITFOR within a second, and the session goes on', async () => {
    const session = await connect();
    const started = Date.now();
    const running = run(session, "WAITFOR DELAY '00:00:30'");
    await new Promise((resolve) => setTimeout(resolve, 200));
    await cancelSqlserver(session);
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(Date.now() - started).toBeLessThan(1200);
    expect((await run(session, 'SELECT 1')).batches.flat()).toEqual([[1]]);
  });

  it('times out a batch that sent a row and then waits, which tedious alone would let run for the hour', async () => {
    const session = await connect({ statementTimeoutMs: 2000 });
    const started = Date.now();
    await expect(run(session, "SELECT 1 WAITFOR DELAY '01:00:00'")).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
    expect(Date.now() - started).toBeLessThan(3000);
    expect((await run(session, 'SELECT 1')).batches.flat()).toEqual([[1]]);
  });

  it('keeps an open transaction open after a cancel', async () => {
    const session = await connect();
    await run(session, 'BEGIN');
    const running = run(session, "WAITFOR DELAY '00:00:30'");
    await new Promise((resolve) => setTimeout(resolve, 200));
    await cancelSqlserver(session);
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(session.transactionState()).toBe('active');
    await run(session, 'ROLLBACK');
  });
});

describe.skipIf(SERVER === null)('read-only sessions: SQL Server 2022', () => {
  it('runs each batch inside its own rolled-back transaction', async () => {
    const session = await connect({ readOnly: true });
    expect((await run(session, 'SELECT @@TRANCOUNT')).batches.flat()).toEqual([[1]]);
    // Never 2: the first batch's transaction was rolled back.
    expect((await run(session, 'SELECT @@TRANCOUNT')).batches.flat()).toEqual([[1]]);
    expect(session.transactionState()).toBe('idle');
  });

  it('refuses a write before sending it', async () => {
    const session = await connect({ readOnly: true });
    await expect(run(session, 'SELECT 1 DELETE FROM sys.objects')).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
  });
});
