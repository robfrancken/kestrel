import type { CellValue } from '@suite/contracts';
import type { ExecuteOptions } from '@suite/driver-api';
import { afterEach, describe, expect, it } from 'vitest';

import { LOCKED_HINT } from '../src/errors';
import { connectSqlite, type SqliteSession } from '../src/session';
import { params, seedFile, signal } from './support';

// Acceptance criterion 7: two sessions on one file work concurrently; writer contention fails with the
// "database is locked" hint after the busy timeout.

const sessions: SqliteSession[] = [];
afterEach(async () => {
  for (const session of sessions.splice(0)) await session.close();
});

async function open(file: string, busyTimeoutMs = 5000): Promise<SqliteSession> {
  const session = await connectSqlite(
    params({ file, options: { busyTimeoutMs: String(busyTimeoutMs) } }),
    signal(),
  );
  sessions.push(session);
  return session;
}

async function rows(session: SqliteSession, sql: string): Promise<CellValue[][]> {
  const out: CellValue[][] = [];
  const options: ExecuteOptions = {
    signal: signal(),
    batchSize: 1000,
    onColumns: () => undefined,
    onRows: (batch) => Promise.resolve(void out.push(...batch)),
  };
  await session.execute(sql, options);
  return out;
}

const SLOW_READ =
  'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n LIMIT 2000000) SELECT count(*) FROM n, t';

describe('two sessions on one file', () => {
  it('run statements at the same time, each on its own thread', async () => {
    const file = seedFile('CREATE TABLE t (a); INSERT INTO t VALUES (1)');
    const [a, b] = [await open(file), await open(file)];
    expect(a.backendId).not.toBe(b.backendId);
    const slow = rows(a, SLOW_READ);
    const started = performance.now();
    expect(await rows(b, 'SELECT a FROM t')).toEqual([[1]]);
    const quick = performance.now() - started;
    expect(await slow).toEqual([[2_000_000]]);
    // b answered while a was still counting.
    expect(quick).toBeLessThan(performance.now() - started);
  });

  it('see each other’s committed writes', async () => {
    const file = seedFile('CREATE TABLE t (a)');
    const [a, b] = [await open(file), await open(file)];
    await rows(a, 'INSERT INTO t VALUES (5)');
    expect(await rows(b, 'SELECT a FROM t')).toEqual([[5]]);
  });

  it('report writer contention as QUERY_ERROR with the locked hint after the busy timeout', async () => {
    const file = seedFile('CREATE TABLE t (a)');
    const holder = await open(file);
    const waiter = await open(file, 300);
    await rows(holder, 'BEGIN IMMEDIATE');
    await rows(holder, 'INSERT INTO t VALUES (1)');
    const started = performance.now();
    const error: unknown = await rows(waiter, 'INSERT INTO t VALUES (2)').catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'QUERY_ERROR', hint: LOCKED_HINT });
    expect((error as { engineCode?: string }).engineCode).toMatch(/^SQLITE_BUSY/);
    expect(performance.now() - started).toBeGreaterThanOrEqual(250);
    await rows(holder, 'COMMIT');
    await rows(waiter, 'INSERT INTO t VALUES (2)');
    expect(await rows(waiter, 'SELECT a FROM t ORDER BY a')).toEqual([[1], [2]]);
  });
});
