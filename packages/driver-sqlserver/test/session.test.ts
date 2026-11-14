import type { CellValue } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { column, fakeTds, run, serverError, session, type FakeEvent } from './support';

// WP 5.3 plan §2.5 and Task 3.3: one batch per execute, its first result set streamed, the rest counted, transaction
// state from the server, and the driver's own statement timeout.

const ID = column('id', 'Int');
const rows = (...values: number[]): FakeEvent[] => values.map((value) => ({ row: [value] }));

afterEach(() => {
  vi.useRealTimers();
});

describe('SqlserverSession.execute', () => {
  it('streams the first result set in batches, one onRows at a time, and counts the others', async () => {
    const port = fakeTds(() => ({
      events: [
        { columns: [ID] },
        ...rows(1, 2, 3, 4, 5),
        { done: 5 },
        { columns: [column('x', 'NVarChar')] },
        { row: ['dropped'] },
        { done: 1 },
      ],
    }));
    let running = 0;
    let most = 0;
    const batches: CellValue[][][] = [];
    const ran = await run(session(port), 'SELECT id FROM t SELECT x FROM u', {
      batchSize: 2,
      onRows: async (batch) => {
        most = Math.max(most, ++running);
        batches.push(batch);
        await new Promise((resolve) => setTimeout(resolve, 1));
        running--;
      },
    });
    expect(ran.columns).toEqual([
      [{ name: 'id', typeName: 'int', kind: 'number', nullable: false, source: null }],
    ]);
    expect(batches).toEqual([[[1], [2]], [[3], [4]], [[5]]]);
    expect(most).toBe(1);
    expect(port.pauses).toBeGreaterThan(0);
    expect(ran.notices).toEqual([
      "This batch returned 1 more result set, which isn't shown. Put GO between the queries, or run them one at a " +
        'time, to see each.',
    ]);
    expect(ran.result).toEqual({
      returnedRows: true,
      rowsAffected: null,
      command: 'SELECT',
      lastInsertId: null,
    });
    expect(port.sent.map((s) => s.sql)).toEqual(['SELECT id FROM t SELECT x FROM u']);
  });

  it('words the notice for several result sets', async () => {
    const port = fakeTds(() => ({ events: [1, 2, 3].flatMap(() => [{ columns: [ID] }, { done: 0 }]) }));
    expect((await run(session(port), 'SELECT 1 SELECT 2 SELECT 3')).notices).toEqual([
      "This batch returned 2 more result sets, which aren't shown. Put GO between the queries, or run them one at a " +
        'time, to see each.',
    ]);
  });

  it('passes PRINT and other messages on as notices', async () => {
    const port = fakeTds(() => ({ events: [{ info: 'hello' }, { done: undefined }] }));
    expect((await run(session(port), "PRINT N'hello'")).notices).toEqual(['hello']);
  });

  it('sums the DONE counts into rowsAffected, or none under SET NOCOUNT ON', async () => {
    const counted = fakeTds(() => ({ events: [{ done: 2 }, { done: undefined }, { done: 3 }] }));
    expect(
      (await run(session(counted), 'UPDATE t SET a = 1 WHERE b = 1 UPDATE u SET a = 1 WHERE b = 2')).result,
    ).toEqual({ returnedRows: false, rowsAffected: 5, command: 'UPDATE', lastInsertId: null });
    const nocount = fakeTds(() => ({ events: [{ done: undefined }, { done: undefined }] }));
    expect(
      (await run(session(nocount), 'SET NOCOUNT ON DELETE FROM t WHERE a = 1')).result.rowsAffected,
    ).toBeNull();
  });

  it('counts the rows an OUTPUT clause returns as changed', async () => {
    const port = fakeTds(() => ({ events: [{ columns: [ID] }, ...rows(7), { done: 1 }] }));
    expect((await run(session(port), 'UPDATE t SET a = 1 OUTPUT inserted.id WHERE id = 7')).result).toEqual({
      returnedRows: true,
      rowsAffected: 1,
      command: 'UPDATE',
      lastInsertId: null,
    });
  });

  it("translates the core's BEGIN, and sends nothing for RELEASE SAVEPOINT", async () => {
    const port = fakeTds();
    await run(session(port), 'BEGIN');
    expect((await run(session(port), 'RELEASE SAVEPOINT a')).result).toEqual({
      returnedRows: false,
      rowsAffected: null,
      command: 'RELEASE',
      lastInsertId: null,
    });
    expect(port.sent.map((s) => s.sql)).toEqual(['BEGIN TRANSACTION']);
  });

  it('binds parameters through sp_executesql, and sends a batch without them', async () => {
    const port = fakeTds();
    const target = session(port);
    await run(target, 'SELECT ? AS a', { params: [5] });
    await run(target, 'SELECT 1');
    expect(port.sent).toEqual([
      { sql: 'SELECT @__p1 AS a', params: [{ name: '__p1', type: 'Int', value: 5 }] },
      { sql: 'SELECT 1', params: null },
    ]);
  });

  it('maps a server error, with its position in the batch', async () => {
    const port = fakeTds(() => ({ error: serverError(207, "Invalid column name 'nope'.", 2) }));
    await expect(run(session(port), 'SELECT 1\nSELECT nope FROM t')).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      engineCode: '207',
      position: { offset: 16, line: 2, column: 8 },
    });
  });

  it('passes on the error of a consumer that fails, and stops the batch', async () => {
    const port = fakeTds(() => ({ events: [{ columns: [ID] }, ...rows(1)], hang: true }));
    const failure = new Error('grid closed');
    await expect(
      run(session(port), 'SELECT 1', { batchSize: 1, onRows: () => Promise.reject(failure) }),
    ).rejects.toBe(failure);
    expect(port.cancels).toBe(1);
  });

  it("cancels on the caller's signal", async () => {
    const port = fakeTds(() => ({ hang: true }));
    const controller = new AbortController();
    const running = run(session(port), 'WAITFOR DELAY "00:01"', { signal: controller.signal });
    await Promise.resolve();
    controller.abort();
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('refuses to run on a closed session', async () => {
    const target = session(fakeTds());
    await target.close();
    expect(target.isAlive()).toBe(false);
    await expect(run(target, 'SELECT 1')).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
  });
});

describe('the statement timeout', () => {
  it('cancels a batch that sent a row and then nothing, and rejects TIMEOUT', async () => {
    vi.useFakeTimers();
    const port = fakeTds(() => ({ events: [{ columns: [ID] }, ...rows(1)], hang: true }));
    const running = run(session(port, { statementTimeoutMs: 1000 }), "SELECT 1 WAITFOR DELAY '01:00:00'");
    const settled = running.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(999);
    expect(port.cancels).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(port.cancels).toBe(1);
    expect(await settled).toMatchObject({ code: 'TIMEOUT' });
  });

  it("doesn't cancel a batch that ends in time", async () => {
    vi.useFakeTimers();
    const port = fakeTds(() => ({ events: [{ done: 1 }], endAfterMs: 999 }));
    const running = run(session(port, { statementTimeoutMs: 1000 }), 'WAITFOR DELAY "00:00:00.999"');
    await vi.advanceTimersByTimeAsync(1500);
    await expect(running).resolves.toBeDefined();
    expect(port.cancels).toBe(0);
  });

  it('covers the time spent waiting for onRows', async () => {
    vi.useFakeTimers();
    const port = fakeTds(() => ({ events: [{ columns: [ID] }, ...rows(1, 2)] }));
    const running = run(session(port, { statementTimeoutMs: 1000 }), 'SELECT id FROM t', {
      batchSize: 1,
      onRows: () => new Promise((resolve) => setTimeout(resolve, 600)),
    });
    const settled = running.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(2000);
    expect(port.cancels).toBe(1);
    expect(await settled).toMatchObject({ code: 'TIMEOUT' });
  });
});

describe('transaction state', () => {
  it('follows the server', async () => {
    const port = fakeTds((sql) => ({ inTransaction: sql === 'BEGIN TRANSACTION' }));
    const target = session(port);
    expect(target.transactionState()).toBe('idle');
    await run(target, 'BEGIN');
    expect(target.transactionState()).toBe('active');
    await run(target, 'COMMIT');
    expect(target.transactionState()).toBe('idle');
  });

  it('is failed when an error dooms the transaction, until it ends', async () => {
    const port = fakeTds((sql) => {
      if (sql === 'BEGIN TRANSACTION') return { inTransaction: true };
      if (sql.startsWith('INSERT')) return { error: serverError(547, 'The INSERT statement conflicted.') };
      if (sql === 'SELECT XACT_STATE()') return { events: [{ columns: [ID] }, { row: [-1] }] };
      if (sql === 'ROLLBACK') return { inTransaction: false };
      return undefined;
    });
    const target = session(port);
    await run(target, 'BEGIN');
    await expect(run(target, 'INSERT INTO t VALUES (1)')).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    expect(target.transactionState()).toBe('failed');
    await run(target, 'ROLLBACK');
    expect(target.transactionState()).toBe('idle');
  });

  it('stays active after an error that leaves the transaction usable', async () => {
    const port = fakeTds((sql) => {
      if (sql === 'BEGIN TRANSACTION') return { inTransaction: true };
      if (sql === 'SELECT XACT_STATE()') return { events: [{ columns: [ID] }, { row: [1] }] };
      return sql.startsWith('SELEC ') ? { error: serverError(102, "Incorrect syntax near '1'.") } : undefined;
    });
    const target = session(port);
    await run(target, 'BEGIN');
    await expect(run(target, 'SELEC 1')).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    expect(target.transactionState()).toBe('active');
  });
});

describe('plan-only EXPLAIN', () => {
  it('turns SHOWPLAN_XML on around the batch, and returns each statement with its plan', async () => {
    const showplan = (text: string) =>
      `<ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan"><BatchSequence><Batch><Statements>` +
      `<StmtSimple StatementText="${text}" StatementType="SELECT"/></Statements></Batch></BatchSequence></ShowPlanXML>`;
    const port = fakeTds((sql) =>
      sql === 'SELECT 1 DELETE FROM t'
        ? {
            events: [
              { columns: [column('Microsoft SQL Server 2005 XML Showplan', 'NText')] },
              { row: [showplan('SELECT 1')] },
              { done: 1 },
              { columns: [column('Microsoft SQL Server 2005 XML Showplan', 'NText')] },
              { row: [showplan('DELETE FROM t')] },
              { done: 1 },
            ],
          }
        : undefined,
    );
    const ran = await run(session(port), 'EXPLAIN SELECT 1 DELETE FROM t');
    expect(port.sent.map((s) => s.sql)).toEqual([
      'SET SHOWPLAN_XML ON',
      'SELECT 1 DELETE FROM t',
      'SET SHOWPLAN_XML OFF',
    ]);
    expect(ran.columns).toEqual([
      [
        { name: 'StatementText', typeName: 'nvarchar(max)', kind: 'text', nullable: false, source: null },
        { name: 'QueryPlan', typeName: 'xml', kind: 'other', nullable: false, source: null },
      ],
    ]);
    expect(ran.batches.flat()).toEqual([
      ['SELECT 1', { $t: 'other', v: showplan('SELECT 1'), typeName: 'xml' }],
      ['DELETE FROM t', { $t: 'other', v: showplan('DELETE FROM t'), typeName: 'xml' }],
    ]);
    expect(ran.result).toEqual({
      returnedRows: true,
      rowsAffected: null,
      command: 'EXPLAIN',
      lastInsertId: null,
    });
  });

  it('turns it off after an error, and marks the session dead when that fails', async () => {
    const port = fakeTds((sql) => {
      if (sql === 'SELECT nope') return { error: serverError(207, "Invalid column name 'nope'.") };
      if (sql === 'SET SHOWPLAN_XML OFF') return { error: serverError(0, 'lost') };
      return undefined;
    });
    const target = session(port);
    await expect(run(target, 'EXPLAIN SELECT nope')).rejects.toMatchObject({ engineCode: '207' });
    expect(port.sent.at(-1)?.sql).toBe('SET SHOWPLAN_XML OFF');
    expect(target.isAlive()).toBe(false);
  });
});

describe('database and schema', () => {
  it('reads them, and switches databases with a quoted name', async () => {
    const port = fakeTds((sql) => {
      if (sql === 'SELECT DB_NAME()') return { events: [{ columns: [ID] }, { row: ['shop'] }] };
      if (sql === 'SELECT SCHEMA_NAME()') return { events: [{ columns: [ID] }, { row: ['dbo'] }] };
      return undefined;
    });
    const target = session(port);
    expect(await target.currentDatabase()).toBe('shop');
    expect(await target.currentSchema()).toBe('dbo');
    await target.useDatabase('a]b');
    expect(port.sent.at(-1)?.sql).toBe('USE [a]]b]');
  });
});
