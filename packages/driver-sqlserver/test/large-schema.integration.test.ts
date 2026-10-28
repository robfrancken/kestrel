import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { SqlserverSession } from '../src/session';
import { connect, SERVER } from './servers';
import { run } from './support';

// WP 5.3 plan Task 4.2 (spec 04 §6), run locally with SUITE_BENCH=1: against 10,000 tables, objects() < 2 s,
// completion() < 3 s and table() < 200 ms, as driver-postgres' large-schema test.

const TABLES = 10_000;

describe.skipIf(!process.env['SUITE_BENCH'] || SERVER === null)('large schema on SQL Server 2022', () => {
  const name = `suite_large_${randomBytes(4).toString('hex')}`;
  let admin: SqlserverSession;
  let session: SqlserverSession;

  beforeAll(async () => {
    admin = await connect();
    await run(admin, `CREATE DATABASE [${name}]`);
    session = await connect({ database: name });
    for (let from = 1; from <= TABLES; from += 500)
      await run(
        session,
        `DECLARE @i int = ${from}; WHILE @i <= ${Math.min(from + 499, TABLES)} BEGIN
           EXEC (N'CREATE TABLE t_' + CAST(@i AS nvarchar(10)) + N' (id int PRIMARY KEY, name nvarchar(100) NOT NULL,
                 amount decimal(10,2), created datetime2 DEFAULT SYSUTCDATETIME(), note varchar(200))');
           SET @i += 1;
         END`,
      );
  }, 600_000);
  afterAll(async () => {
    await session.close();
    await run(
      admin,
      `ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${name}]`,
    );
    await admin.close();
  }, 120_000);

  const timed = async <T>(label: string, fn: () => Promise<T>): Promise<{ value: T; ms: number }> => {
    await fn(); // warm the catalog caches once
    const started = performance.now();
    const value = await fn();
    const ms = performance.now() - started;
    console.log(`[bench mssql2022] ${label}: ${ms.toFixed(0)} ms`);
    return { value, ms };
  };

  it('lists objects in under 2 s', async () => {
    const { value, ms } = await timed('objects()', () =>
      session.introspector.objects({ database: null, schema: 'dbo' }, ['table', 'view']),
    );
    expect(value.filter((n) => n.ref.kind === 'table')).toHaveLength(TABLES);
    expect(ms).toBeLessThan(2000);
  });

  it('builds completion data in under 3 s', async () => {
    const { value, ms } = await timed('completion()', () =>
      session.introspector.completion({ database: null, schema: null }),
    );
    expect(value.tables).toHaveLength(TABLES);
    expect(ms).toBeLessThan(3000);
  });

  it('describes one table in under 200 ms', async () => {
    const ref = { connectionId: '', database: null, schema: 'dbo', name: 't_5000', kind: 'table' as const };
    const { value, ms } = await timed('table()', () => session.introspector.table(ref));
    expect(value.columns).toHaveLength(5);
    expect(ms).toBeLessThan(200);
  });
});
