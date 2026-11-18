import { ExplainPlanSchema, type CellValue } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { planStatement, type ExplainDeps, type ExplainPlanParams } from '#core/explain/plan';
import { silentLogger } from '#core/index';

import { liveDatabase, server } from './live';

// explain.plan on real servers (WP 5.9 plan, Task E4): the fixture queries, the seqScanLarge highlight from the
// table's estimated size, a plan-only write, and ANALYZE's rollback, confirmation and cancel. Needs the Docker test
// environment (`pnpm test:env:up`). Postgres now; MySQL and MariaDB join once their drivers plan (PR D2). SQLite
// needs no server: test/explain/plan.test.ts and test/contract/explain.contract.ts cover it.

const SETUP = [
  'CREATE TABLE suite_customers (id serial PRIMARY KEY, email text NOT NULL UNIQUE, name text)',
  `CREATE TABLE suite_orders (id serial PRIMARY KEY, customer_id integer NOT NULL REFERENCES suite_customers (id),
    placed date NOT NULL, total numeric NOT NULL)`,
  'CREATE INDEX suite_orders_customer ON suite_orders (customer_id)',
  'CREATE TABLE suite_big (id integer PRIMARY KEY, label text NOT NULL)',
  "INSERT INTO suite_customers (email, name) VALUES ('ann@example.com', 'Ann'), ('bob@example.com', 'Bob')",
  "INSERT INTO suite_orders (customer_id, placed, total) VALUES (1, '2026-09-30', 12.5), (2, '2026-10-01', 3)",
  "INSERT INTO suite_big SELECT x, 'row ' || x FROM generate_series(1, 20000) x",
  // The estimates seqScanLarge reads.
  'ANALYZE',
];

const QUERIES = {
  point: 'SELECT * FROM suite_customers WHERE id = 1',
  scan: "SELECT * FROM suite_big WHERE label = 'row 5'",
  join:
    'SELECT c.name, count(*) FROM suite_customers c JOIN suite_orders o ON o.customer_id = c.id ' +
    'GROUP BY c.name ORDER BY count(*) DESC',
  write: 'UPDATE suite_customers SET name = name WHERE id = 1',
};

describe.each(['pg14', 'pg18'] as const)('explain.plan on %s', (name) => {
  let live: Awaited<ReturnType<typeof liveDatabase>>;
  let deps: ExplainDeps;

  /** Runs `sql` on `key` and returns its rows. */
  async function rows(sql: string, key: `tab:${string}` = 'tab:setup'): Promise<CellValue[][]> {
    const session = await live.internals.connections.session('db', key);
    const found: CellValue[][] = [];
    await session.execute(sql, {
      origin: 'editor',
      signal: new AbortController().signal,
      batchSize: 100,
      onColumns: () => undefined,
      onRows: (batch) => {
        found.push(...batch);
        return Promise.resolve();
      },
    });
    return found;
  }

  const plan = (
    params: Partial<ExplainPlanParams> & { sql: string },
    signal = new AbortController().signal,
  ) => planStatement(deps, { connectionId: 'db', sessionKey: 'tab:t1', ...params }, signal);

  const environment = (tag: 'production' | 'development'): void => {
    const config = live.store.connections.get('db');
    if (!config) throw new Error('expected the connection');
    live.store.connections.save({ ...config, environment: tag });
  };

  beforeAll(async () => {
    live = await liveDatabase(server(name));
    for (const statement of SETUP) await rows(statement);
    deps = {
      safety: live.runtime.safety,
      store: live.store,
      logger: silentLogger,
      connections: live.internals.connections,
      protection: live.internals.protection,
    };
  });
  afterAll(() => live.cleanup());

  it.each(Object.entries(QUERIES))('plans the %s query', async (_, sql) => {
    const answer = await plan({ sql });
    if (answer.status !== 'done') throw new Error('a plan-only explain asks nothing here');
    expect(ExplainPlanSchema.parse(answer.plan)).toEqual(answer.plan);
    expect(answer.plan).toMatchObject({ engine: 'postgres', analyzed: false });
  });

  it("flags the scan of suite_big as seqScanLarge, from the table's estimated size", async () => {
    const answer = await plan({ sql: QUERIES.scan });
    if (answer.status !== 'done') throw new Error('a plan-only explain asks nothing here');
    expect(answer.plan.highlights.map((h) => h.kind)).toContain('seqScanLarge');
  });

  it('plans a write without running it', async () => {
    await plan({ sql: "UPDATE suite_customers SET name = 'Changed' WHERE id = 1" });
    expect(await rows('SELECT name FROM suite_customers WHERE id = 1')).toEqual([['Ann']]);
  });

  it('ANALYZE of a DELETE on a production connection asks, then rolls back what it ran', async () => {
    environment('production');
    try {
      const params = { sql: 'DELETE FROM suite_orders WHERE id = 1', analyze: true };
      const asked = await plan(params);
      if (asked.status !== 'needsConfirmation') throw new Error('expected a confirmation');
      const done = await plan({ ...params, confirmationToken: asked.token });
      expect(done).toMatchObject({ status: 'done', plan: { analyzed: true } });
      expect(await rows('SELECT count(*)::int FROM suite_orders')).toEqual([[2]]);
    } finally {
      environment('development');
    }
  });

  it("ANALYZE inside the tab's open transaction keeps its earlier insert", async () => {
    await rows('BEGIN', 'tab:t2');
    try {
      await rows("INSERT INTO suite_customers (email, name) VALUES ('carol@example.com', 'Carol')", 'tab:t2');
      const done = await plan({
        sql: "INSERT INTO suite_customers (email, name) VALUES ('dave@example.com', 'Dave')",
        analyze: true,
        sessionKey: 'tab:t2',
      });
      expect(done).toMatchObject({ status: 'done', plan: { analyzed: true } });
      const session = await live.internals.connections.session('db', 'tab:t2');
      expect(session.state().transaction).toBe('active');
      expect(await rows('SELECT name FROM suite_customers WHERE id > 2 ORDER BY id', 'tab:t2')).toEqual([
        ['Carol'],
      ]);
    } finally {
      await rows('ROLLBACK', 'tab:t2');
    }
  });

  it('cancels ANALYZE of pg_sleep on the server, and the session runs the next statement', async () => {
    const controller = new AbortController();
    const planned = plan({ sql: 'SELECT pg_sleep(5)', analyze: true }, controller.signal);
    setTimeout(() => controller.abort(), 200);
    const started = performance.now();
    await expect(planned).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(performance.now() - started).toBeLessThan(4_000);
    await expect(plan({ sql: 'SELECT 1', analyze: true })).resolves.toMatchObject({ status: 'done' });
  });
});
