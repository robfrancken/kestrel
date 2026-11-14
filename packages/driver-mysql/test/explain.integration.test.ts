import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { ExplainPlanSchema, type CellValue } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMysql, type MysqlSession } from '../src/connect';
import { explainMysql } from '../src/explain';
import { setupSql } from './conformance.fixture';
import { asRoot, params, SERVERS, type TestServer } from './servers';

// explainPlan against the Docker servers (WP 5.9 plan, Task D2; needs pnpm test:env:up). The fixture queries are
// planned on every MySQL and MariaDB server, plan-only and with ANALYZE, and each plan must pass ExplainPlanSchema.
// With SUITE_CAPTURE_EXPLAIN=1 the server's text replaces explain/raw/<server>-<query>[-analyze].txt; then refresh
// explain/golden/ with `pnpm test:unit packages/driver-mysql/test/explain-normalize.test.ts -u` and review the diff.

const CAPTURE = process.env['SUITE_CAPTURE_EXPLAIN'] === '1';
const RAW = path.join(import.meta.dirname, 'explain', 'raw');

/** The fixture queries of the 5.9 plan, on the conformance tables; `write` is planned only. */
const QUERIES: { name: string; sql: string; analyze: boolean }[] = [
  { name: 'point', sql: 'SELECT * FROM suite_customers WHERE id = 1', analyze: true },
  // The MySQL fixture's suite_big names its text column `payload`.
  { name: 'scan', sql: `SELECT * FROM suite_big WHERE payload = 'row 5'`, analyze: true },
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

describe.each(SERVERS)('explainPlan on $label', (server: TestServer) => {
  const database = `suite_explain_${randomBytes(3).toString('hex')}`;
  let session: MysqlSession;

  async function rows(sql: string): Promise<CellValue[][]> {
    const found: CellValue[][] = [];
    await session.execute(sql, {
      signal: signal(),
      batchSize: 100,
      onColumns: () => undefined,
      onRows: (batch) => {
        found.push(...batch);
        return Promise.resolve();
      },
    });
    return found;
  }

  beforeAll(async () => {
    await asRoot(server, [
      `CREATE DATABASE \`${database}\``,
      `USE \`${database}\``,
      ...setupSql(server.flavor),
      'ANALYZE TABLE suite_customers, suite_orders, suite_big',
    ]);
    session = await connectMysql(params(server, { database }), signal(), server.flavor);
  }, 120_000);
  afterAll(async () => {
    await session.close();
    await asRoot(server, [`DROP DATABASE \`${database}\``]);
  });

  /** Plans `sql`, capturing the server's text when asked. */
  async function plan(name: string, sql: string, analyze: boolean) {
    const result = await explainMysql(session, sql, { analyze, signal: signal() });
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
        expect(result).toMatchObject({ engine: server.flavor, analyzed: analyze, highlights: [] });
      });

  it('reads the scanned table and marks the full scan', async () => {
    const result = await plan('scan', `SELECT * FROM suite_big WHERE payload = 'row 5'`, false);
    const scanned: (string | null)[] = [];
    const stack = [result.root];
    for (let node = stack.pop(); node; node = stack.pop()) {
      if (node.fullScan) scanned.push(node.relation?.name ?? null);
      stack.push(...node.children);
    }
    expect(scanned).toEqual(['suite_big']);
  });

  it('plans a write without running it', async () => {
    await explainMysql(session, `UPDATE suite_customers SET name = 'changed' WHERE id = 1`, {
      analyze: false,
      signal: signal(),
    });
    expect(await rows('SELECT name FROM suite_customers WHERE id = 1')).toEqual([['Ada']]);
  });

  it('the server refuses a second statement', async () => {
    await expect(
      explainMysql(session, 'SELECT 1; SELECT 2', { analyze: false, signal: signal() }),
    ).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    // Nothing ran, and the session is still usable.
    await expect(
      explainMysql(session, 'SELECT 1', { analyze: false, signal: signal() }),
    ).resolves.toMatchObject({
      analyzed: false,
    });
  });
});
