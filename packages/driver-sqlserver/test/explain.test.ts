import { describe, expect, it } from 'vitest';

import { explainSqlserver } from '../src/explain';
import { SHOWPLAN_MAX_BYTES } from '../src/explain/normalize';
import { column, fakeTds, serverError, session } from './support';

// WP 5.3 plan Task 4.3: the plan-only and analysed sequences on a session.

const SHOWPLAN = 'Microsoft SQL Server 2005 XML Showplan';
const plan = (text: string) =>
  `<ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan"><BatchSequence><Batch><Statements>` +
  `<StmtSimple StatementText="${text}" StatementType="SELECT"><QueryPlan CompileTime="1"><RelOp NodeId="0" PhysicalOp="Constant Scan" LogicalOp="Constant Scan" EstimateRows="1"/></QueryPlan></StmtSimple>` +
  `</Statements></Batch></BatchSequence></ShowPlanXML>`;
const options = { signal: new AbortController().signal };

describe('explainSqlserver', () => {
  it('plans without running: SHOWPLAN_XML on, the batch, then off', async () => {
    const port = fakeTds((sql) =>
      sql === 'SELECT 1'
        ? { events: [{ columns: [column(SHOWPLAN, 'NText')] }, { row: [plan('SELECT 1')] }] }
        : undefined,
    );
    const result = await explainSqlserver(session(port), 'SELECT 1', { ...options, analyze: false });
    expect(port.sent.map((s) => s.sql)).toEqual(['SET SHOWPLAN_XML ON', 'SELECT 1', 'SET SHOWPLAN_XML OFF']);
    expect(result).toMatchObject({
      engine: 'sqlserver',
      analyzed: false,
      root: { type: 'SELECT', detail: 'SELECT 1' },
    });
  });

  it('analyses with STATISTICS XML, dropping the data result sets', async () => {
    const port = fakeTds((sql) =>
      sql === 'SELECT 1'
        ? {
            events: [
              { columns: [column('', 'Int')] },
              { row: [1] },
              { columns: [column(SHOWPLAN, 'NText')] },
              { row: [plan('SELECT 1')] },
            ],
          }
        : undefined,
    );
    const result = await explainSqlserver(session(port), 'SELECT 1', { ...options, analyze: true });
    expect(port.sent.map((s) => s.sql)).toEqual([
      'SET STATISTICS XML ON',
      'SELECT 1',
      'SET STATISTICS XML OFF',
    ]);
    expect(result).toMatchObject({ analyzed: true, root: { children: [{ type: 'Constant Scan' }] } });
  });

  it('turns STATISTICS XML off even when the batch fails', async () => {
    const port = fakeTds((sql) =>
      sql === 'SELEC 1'
        ? { error: Object.assign(new Error('x'), { code: 'EREQUEST', number: 102 }) }
        : undefined,
    );
    await expect(
      explainSqlserver(session(port), 'SELEC 1', { ...options, analyze: true }),
    ).rejects.toMatchObject({
      code: 'QUERY_ERROR',
    });
    expect(port.sent.at(-1)?.sql).toBe('SET STATISTICS XML OFF');
  });

  it("refuses a session that isn't SQL Server's", async () => {
    await expect(
      explainSqlserver({} as never, 'SELECT 1', { ...options, analyze: false }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });
});

describe('EXPLAIN ANALYZE and transactions', () => {
  // Review of #439: the core rolls ANALYZE back, so a batch that ends that transaction would keep its changes.
  const analyze = { ...options, analyze: true };
  const kept = { code: 'QUERY_ERROR', message: expect.stringContaining('may have been kept') as string };

  it('refuses a batch that holds a transaction statement, before sending anything', async () => {
    const port = fakeTds();
    port.transaction = true;
    for (const sql of [
      'UPDATE t SET a=1 WHERE id=1; COMMIT',
      'COMMIT',
      'UPDATE t SET a = 1\nROLLBACK TRANSACTION',
      'SAVE TRANSACTION x',
    ])
      await expect(explainSqlserver(session(port), sql, analyze)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    expect(port.sent).toEqual([]);
  });

  it('refuses a setting that would stop the rollback after it running, on a writable connection too', async () => {
    const port = fakeTds();
    port.transaction = true;
    for (const sql of ['UPDATE t SET a = 1 SET NOEXEC ON', 'SET FMTONLY ON', 'SELECT 1; SET SHOWPLAN_XML ON'])
      await expect(explainSqlserver(session(port), sql, analyze)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    expect(port.sent).toEqual([]);
  });

  it('refuses the plans of a batch that ended the transaction it ran in', async () => {
    const port = fakeTds((sql) =>
      sql === "EXEC('COMMIT')"
        ? {
            events: [{ columns: [column(SHOWPLAN, 'NText')] }, { row: [plan('COMMIT')] }],
            inTransaction: false,
          }
        : undefined,
    );
    port.transaction = true;
    await expect(explainSqlserver(session(port), "EXEC('COMMIT')", analyze)).rejects.toMatchObject(kept);
    expect(port.sent.at(-1)?.sql).toBe('SET STATISTICS XML OFF');
  });

  it('notices a batch that committed and began again, and one that failed after committing', async () => {
    const port = fakeTds((sql) => {
      if (sql === "EXEC('COMMIT; BEGIN TRAN')") return { restartsTransaction: true };
      if (sql === "EXEC('COMMIT') SELECT 1/0")
        return { inTransaction: false, error: serverError(8134, 'Divide by zero error encountered.') };
      return undefined;
    });
    port.transaction = true;
    await expect(
      explainSqlserver(session(port), "EXEC('COMMIT; BEGIN TRAN')", analyze),
    ).rejects.toMatchObject(kept);
    await expect(explainSqlserver(session(port), "EXEC('COMMIT') SELECT 1/0", analyze)).rejects.toMatchObject(
      kept,
    );
  });

  it('plans a batch that holds COMMIT without running it', async () => {
    const port = fakeTds((sql) =>
      sql.startsWith('UPDATE')
        ? { events: [{ columns: [column(SHOWPLAN, 'NText')] }, { row: [plan('UPDATE')] }] }
        : undefined,
    );
    await explainSqlserver(session(port), 'UPDATE t SET a=1 WHERE id=1; COMMIT', {
      ...options,
      analyze: false,
    });
    expect(port.sent.map((s) => s.sql)).toEqual([
      'SET SHOWPLAN_XML ON',
      'UPDATE t SET a=1 WHERE id=1; COMMIT',
      'SET SHOWPLAN_XML OFF',
    ]);
  });
});

describe('the plan size cap', () => {
  it('cancels the batch once its plans pass SHOWPLAN_MAX_BYTES, and says the plan is too large', async () => {
    // Each is just over a quarter of the cap in UTF-16 bytes: the fourth passes it, and the fifth never comes.
    const showplan = [
      { columns: [column(SHOWPLAN, 'NText')] },
      { row: ['x'.repeat(SHOWPLAN_MAX_BYTES / 8 + 1)] },
    ];
    const port = fakeTds((sql) =>
      sql === 'SELECT 1' ? { events: Array.from({ length: 5 }, () => showplan).flat() } : undefined,
    );
    await expect(
      explainSqlserver(session(port), 'SELECT 1', { ...options, analyze: false }),
    ).rejects.toMatchObject({ code: 'QUERY_ERROR', message: 'This plan is too large to show.' });
    expect(port.cancels).toBe(1);
    expect(port.sent.at(-1)?.sql).toBe('SET SHOWPLAN_XML OFF');
  });
});
