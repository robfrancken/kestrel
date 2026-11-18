import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { ExplainPlanSchema } from '@suite/contracts';
import type { IntrospectionStatement } from '@suite/driver-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { explainPostgres } from '../src/explain';
import type { PostgresSession } from '../src/session';
import { SETUP_SQL } from './conformance.fixture';
import { run, scratchDatabase, SERVERS, type Server } from './support';

// explainPlan against the published servers (WP 5.9 plan, Task D1; needs pnpm test:env:up). The fixture queries are
// planned on 14 and 18, plan-only and with ANALYZE, and each plan must pass ExplainPlanSchema. With
// SUITE_CAPTURE_EXPLAIN=1 the server's text replaces explain/raw/<server>-<query>[-analyze].txt; then refresh explain/golden/ with
// `pnpm test:unit packages/driver-postgres/test/explain-normalize.test.ts -u` and review the diff.

const CAPTURE = process.env['SUITE_CAPTURE_EXPLAIN'] === '1';
const RAW = path.join(import.meta.dirname, 'explain', 'raw');

/** The fixture queries of the 5.9 plan, on the conformance tables; `write` is planned only. */
const QUERIES: { name: string; sql: string; analyze: boolean; setup?: string }[] = [
  { name: 'point', sql: 'SELECT * FROM suite_customers WHERE id = 1', analyze: true },
  { name: 'scan', sql: `SELECT * FROM suite_big WHERE label = 'row 5'`, analyze: true },
  {
    name: 'join',
    sql:
      'SELECT c.name, count(*) FROM suite_customers c JOIN suite_orders o ON o.customer_id = c.id ' +
      'GROUP BY c.name ORDER BY count(*) DESC',
    analyze: true,
  },
  { name: 'write', sql: 'UPDATE suite_customers SET name = name WHERE id = 1', analyze: false },
];

const signal = () => new AbortController().signal;

describe.each(SERVERS)('explainPlan on $label', (server: Server) => {
  let db: Awaited<ReturnType<typeof scratchDatabase>>;
  let session: PostgresSession;

  beforeAll(async () => {
    db = await scratchDatabase(server, 'pg-explain');
    session = await db.connect();
    for (const sql of SETUP_SQL) await run(session, sql);
    await run(session, 'ANALYZE');
  }, 60_000);
  afterAll(async () => {
    await session.close();
    await db.drop();
  });

  /** Plans `sql`, capturing the server's text when asked. */
  async function plan(name: string, sql: string, analyze: boolean) {
    const result = await explainPostgres(session, sql, { analyze, signal: signal() });
    if (CAPTURE)
      writeFileSync(
        path.join(RAW, `${server.label}-${name}${analyze ? '-analyze' : ''}.txt`),
        result.raw.text,
      );
    return result;
  }

  for (const query of QUERIES)
    for (const analyze of query.analyze ? [false, true] : [false])
      it(`plans ${query.name}${analyze ? ' with ANALYZE' : ''}`, async () => {
        const result = await plan(query.name, query.sql, analyze);
        expect(ExplainPlanSchema.parse(result)).toEqual(result);
        expect(result).toMatchObject({ engine: 'postgres', analyzed: analyze, highlights: [] });
        expect(result.root.loops === null).toBe(!analyze);
      });

  it('plans a write without running it', async () => {
    const sql = `UPDATE suite_customers SET name = 'changed' WHERE id = 1`;
    await explainPostgres(session, sql, { analyze: false, signal: signal() });
    const { rows } = await run(session, 'SELECT name FROM suite_customers WHERE id = 1');
    expect(rows).toEqual([['Ada']]);
  });

  it('reads the relation and its schema from VERBOSE', async () => {
    const result = await plan('scan', `SELECT * FROM suite_big WHERE label = 'row 5'`, false);
    expect(result.root.type).toMatch(/Seq Scan$/);
    expect(result.root).toMatchObject({
      relation: { schema: 'public', name: 'suite_big', kind: 'table' },
      fullScan: true,
    });
  });

  it('a sort that spills is marked', async () => {
    await run(session, `SET work_mem = '64kB'`);
    try {
      const result = await plan('spill', 'SELECT * FROM suite_big ORDER BY label', true);
      expect(result.root).toMatchObject({ type: 'Sort', spilled: true });
    } finally {
      await run(session, 'RESET work_mem');
    }
  });

  it('never-executed nodes have zero loops', async () => {
    const result = await plan('never', `SELECT * FROM suite_big WHERE id = 1 AND now() < '2000-01-01'`, true);
    expect(result.root.children[0]).toMatchObject({ actualRows: 0, loops: 0 });
  });

  it('reports the EXPLAIN it sent', async () => {
    const reported: IntrospectionStatement[] = [];
    await explainPostgres(session, 'SELECT 1', {
      analyze: false,
      signal: signal(),
      onStatement: (statement) => reported.push(statement),
    });
    expect(reported).toEqual([
      expect.objectContaining({ sql: 'EXPLAIN (FORMAT JSON, VERBOSE) SELECT 1', status: 'ok' }),
    ]);
  });

  it('the server refuses a second statement', async () => {
    await expect(
      explainPostgres(session, 'SELECT 1; SELECT 2', { analyze: false, signal: signal() }),
    ).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    // Nothing ran, and the session is still usable.
    await expect(
      explainPostgres(session, 'SELECT 1', { analyze: false, signal: signal() }),
    ).resolves.toMatchObject({ analyzed: false });
  });
});
