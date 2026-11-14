import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { ExplainPlanSchema } from '@suite/contracts';
import type { ExecuteOptions } from '@suite/driver-api';
import { COCKROACH_SERVER, testCredentials, testDatabaseName } from '@suite/test-env';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectPostgres } from '#driver-postgres/connect';
import { explainCockroach } from '#driver-postgres/profiles/cockroachdb/explain';
import type { PostgresSession } from '#driver-postgres/session';
import { COCKROACH_SETUP_SQL, cockroachParams } from './conformance.fixture';

// explainPlan against the CockroachDB node (WP 5.6 plan §2.7; needs pnpm test:env:up, so it runs in the dev run). The
// fixture queries are planned, plan-only and with ANALYZE, and each plan must pass ExplainPlanSchema. With
// SUITE_CAPTURE_EXPLAIN=1 the node's text replaces explain/raw/cockroachdb-<query>[-analyze].txt; then refresh
// explain/golden/ with `pnpm test:unit packages/driver-postgres/test/cockroachdb/explain.test.ts -u` and review it.

const CAPTURE = process.env['SUITE_CAPTURE_EXPLAIN'] === '1';
const RAW = path.join(import.meta.dirname, 'explain', 'raw');

const QUERIES: { name: string; sql: string; analyze: boolean }[] = [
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

const env = {
  label: 'cockroachdb',
  host: COCKROACH_SERVER.host,
  port: COCKROACH_SERVER.port,
  user: COCKROACH_SERVER.user,
  password: testCredentials().pgPassword,
  tempDir: null,
};
const signal = () => new AbortController().signal;
const discard: ExecuteOptions = {
  signal: signal(),
  batchSize: 1000,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
};

describe('explainPlan on CockroachDB', () => {
  const database = testDatabaseName('crdb_explain');
  let admin: PostgresSession;
  let session: PostgresSession;

  beforeAll(async () => {
    admin = await connectPostgres(cockroachParams(env, 'defaultdb'), signal(), 'cockroachdb');
    await admin.execute(`CREATE DATABASE "${database}"`, discard);
    session = await connectPostgres(cockroachParams(env, database), signal(), 'cockroachdb');
    for (const sql of COCKROACH_SETUP_SQL) await session.execute(sql, discard);
  }, 120_000);
  afterAll(async () => {
    await session?.close();
    await admin?.execute(`DROP DATABASE IF EXISTS "${database}" CASCADE`, discard);
    await admin?.close();
  });

  for (const query of QUERIES)
    for (const analyze of query.analyze ? [false, true] : [false])
      it(`plans ${query.name}${analyze ? ' with ANALYZE' : ''}`, async () => {
        const result = await explainCockroach(session, query.sql, { analyze, signal: signal() });
        if (CAPTURE)
          writeFileSync(
            path.join(RAW, `cockroachdb-${query.name}${analyze ? '-analyze' : ''}.txt`),
            result.raw.text,
          );
        expect(ExplainPlanSchema.parse(result)).toEqual(result);
        expect(result).toMatchObject({ engine: 'cockroachdb', analyzed: analyze, highlights: [] });
      });

  // Only reads and writes are analysed: the rest takes effect at once (review of #445).
  it.each([
    'CREATE INDEX suite_x ON suite_big (label)',
    'USE defaultdb',
    `SET application_name = 'x'`,
    'REFRESH MATERIALIZED VIEW suite_matview',
  ])('refuses ANALYZE of %s before it reaches the node', async (sql) => {
    await expect(explainCockroach(session, sql, { analyze: true, signal: signal() })).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
    const [row] = (await session.client.query<{ name: string }>('SELECT current_database() AS name')).rows;
    expect(row?.name).toBe(database);
  });

  it('reads a full scan of the big table', async () => {
    const result = await explainCockroach(session, `SELECT * FROM suite_big WHERE label = 'row 5'`, {
      analyze: false,
      signal: signal(),
    });
    const scans: (boolean | null)[] = [];
    const stack = [result.root];
    for (let node = stack.pop(); node; node = stack.pop()) {
      if (node.relation?.name === 'suite_big') scans.push(node.fullScan);
      stack.push(...node.children);
    }
    expect(scans).toContain(true);
  });
});
