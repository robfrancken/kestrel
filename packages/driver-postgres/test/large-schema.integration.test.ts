import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { PostgresSession } from '../src/session';
import { run, scratchDatabase, SERVERS, type Server } from './support';

// WP 1.1 acceptance criterion 5, run locally with SUITE_BENCH=1: against 10,000 tables, objects() < 2 s,
// completion() < 3 s and table() < 200 ms.

const TABLES = 10_000;

describe.skipIf(!process.env['SUITE_BENCH']).each(SERVERS)('large schema on $label', (server: Server) => {
  let db: Awaited<ReturnType<typeof scratchDatabase>>;
  let session: PostgresSession;

  beforeAll(async () => {
    db = await scratchDatabase(server, 'pg-large-schema');
    session = await db.connect();
    // In batches: one transaction holding 10,000 new tables would run out of lock slots.
    for (let from = 1; from <= TABLES; from += 500)
      await run(
        session,
        `DO $$ BEGIN
           FOR i IN ${from}..${Math.min(from + 499, TABLES)} LOOP
             EXECUTE format('CREATE TABLE t_%s (id integer PRIMARY KEY, name text NOT NULL, amount numeric(10,2),
                             created timestamptz DEFAULT now(), note varchar(200))', i);
           END LOOP;
         END $$`,
      );
  }, 600_000);
  afterAll(async () => {
    await session.close();
    await db.drop();
  }, 120_000);

  const timed = async <T>(label: string, fn: () => Promise<T>): Promise<{ value: T; ms: number }> => {
    await fn(); // warm the catalog caches once
    const started = performance.now();
    const value = await fn();
    const ms = performance.now() - started;
    console.log(`[bench ${server.label}] ${label}: ${ms.toFixed(0)} ms`);
    return { value, ms };
  };

  it('lists objects in under 2 s', async () => {
    const { value, ms } = await timed('objects()', () =>
      session.introspector.objects({ database: db.name, schema: 'public' }),
    );
    expect(value.filter((n) => n.ref.kind === 'table')).toHaveLength(TABLES);
    expect(ms).toBeLessThan(2000);
  });

  it('builds completion data in under 3 s', async () => {
    const { value, ms } = await timed('completion()', () =>
      session.introspector.completion({ database: db.name, schema: null }),
    );
    expect(value.tables).toHaveLength(TABLES);
    expect(ms).toBeLessThan(3000);
  });

  it('describes one table in under 200 ms', async () => {
    const ref = {
      connectionId: '',
      database: db.name,
      schema: 'public',
      name: 't_5000',
      kind: 'table' as const,
    };
    const { value, ms } = await timed('table()', () => session.introspector.table(ref));
    expect(value.columns).toHaveLength(5);
    expect(ms).toBeLessThan(200);
  });
});
