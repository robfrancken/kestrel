import type { DriverSession } from '@suite/driver-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { libsqlDescriptor } from '../src';
import { IDLE_LIMIT_MS, KEEPALIVE_MS } from '../src/session';
import { createFakeSqld, type FakeSqld } from './support/fake-sqld';
import { params, signal, TOKEN } from './support/params';

// Idle streams (plan §2.5, Q9): a libSQL server drops a stream 10 s after its last request. Inside a transaction
// the session keeps its stream alive; outside one it reports itself dead after 8 s, so the core reconnects it and
// runs the startup SQL again; a stream lost inside a transaction is CONNECTION_LOST.

let fake: FakeSqld;
let session: DriverSession;

const run = (sql: string) =>
  session.execute(sql, {
    signal: signal(),
    batchSize: 100,
    onColumns: () => undefined,
    onRows: () => Promise.resolve(),
  });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  fake = createFakeSqld({ token: TOKEN, now: () => Date.now() });
  session = await libsqlDescriptor.connect(params(fake), signal());
  await run('CREATE TABLE t (a)');
});
afterEach(async () => {
  await session.close();
  fake.close();
  vi.useRealTimers();
});

describe('idle sessions', () => {
  it('report themselves dead 8 s after their last request, outside a transaction', async () => {
    expect(IDLE_LIMIT_MS).toBe(8_000);
    await vi.advanceTimersByTimeAsync(IDLE_LIMIT_MS - 1);
    expect(session.isAlive()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(session.isAlive()).toBe(false);
  });

  it('keep a transaction open across 30 s of idle time, then commit it', async () => {
    expect(KEEPALIVE_MS).toBe(4_000);
    await run('BEGIN');
    await run('INSERT INTO t VALUES (1)');
    const before = fake.requests.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fake.requests.length).toBeGreaterThanOrEqual(before + 7);
    expect(session.isAlive()).toBe(true);
    await run('COMMIT');
    expect(session.transactionState()).toBe('idle');
    const rows: unknown[] = [];
    await session.execute('SELECT count(*) FROM t', {
      signal: signal(),
      batchSize: 10,
      onColumns: () => undefined,
      onRows: (batch) => Promise.resolve(void rows.push(...batch)),
    });
    expect(rows).toEqual([[1]]);
  });

  it('stop the keep-alive once the transaction ends', async () => {
    await run('BEGIN');
    await run('ROLLBACK');
    const before = fake.requests.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fake.requests.length).toBe(before);
  });

  it('report a stream lost inside a transaction as CONNECTION_LOST, and are dead afterwards', async () => {
    await run('BEGIN');
    fake.expireStreams();
    await expect(run('INSERT INTO t VALUES (2)')).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
    expect(session.transactionState()).toBe('idle');
    expect(session.isAlive()).toBe(false);
  });

  it('run a statement on a new stream when the server dropped an idle one outside a transaction', async () => {
    fake.expireStreams();
    await expect(run('INSERT INTO t VALUES (3)')).resolves.toMatchObject({ rowsAffected: 1 });
  });
});
