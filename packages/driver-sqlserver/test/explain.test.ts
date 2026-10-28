import { describe, expect, it } from 'vitest';

import { explainSqlserver } from '../src/explain';
import { column, fakeTds, session } from './support';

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
