import type { ExecuteOptions } from '@suite/driver-api';
import { afterEach, describe, expect, it } from 'vitest';

import { sqliteDescriptor } from '../src';
import { connectSqlite, type SqliteSession } from '../src/session';
import { params, seedFile, signal } from './support';

// Cancel (WP 1.3 item 4, acceptance criterion 2): terminate the worker, respawn it on the next call.

const sessions: SqliteSession[] = [];
afterEach(async () => {
  for (const session of sessions.splice(0)) await session.close();
});

async function open(file = ':memory:'): Promise<SqliteSession> {
  const session = await connectSqlite(params({ file }), signal());
  sessions.push(session);
  return session;
}

const ENDLESS_ROWS = 'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n) SELECT x FROM n';
/** Never hands a row back to JavaScript until it is done, so the thread can't stop early. */
const LONG_AGGREGATE =
  'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n LIMIT 10000000) SELECT count(*) FROM n';

function options(overrides: Partial<ExecuteOptions> = {}): ExecuteOptions {
  return {
    signal: signal(),
    batchSize: 1000,
    onColumns: () => undefined,
    onRows: () => Promise.resolve(),
    ...overrides,
  };
}

const count = async (session: SqliteSession, sql: string): Promise<unknown> => {
  let value: unknown;
  await session.execute(sql, options({ onRows: (rows) => Promise.resolve(void (value = rows[0]?.[0])) }));
  return value;
};

const settle = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => null,
    (error: unknown) => error,
  );

describe('cancel', () => {
  it('interrupts a long recursive CTE within 1 s, ends its thread, and the next statement respawns', async () => {
    const session = await open();
    const before = session.backendId;
    const worker = session.worker;
    const running = settle(session.execute(ENDLESS_ROWS, options()));
    await new Promise((resolve) => setTimeout(resolve, 200));
    const started = performance.now();
    await sqliteDescriptor.cancel(session, () => Promise.reject(new Error('SQLite needs no aux session')));
    expect(await running).toMatchObject({ code: 'CANCELLED' });
    expect(performance.now() - started).toBeLessThan(1000);
    await worker?.exited;
    expect(performance.now() - started).toBeLessThan(1000);
    expect(session.isAlive()).toBe(true);
    expect(await count(session, 'SELECT 7')).toBe(7);
    expect(session.backendId).not.toBe(before);
  });

  it('ends a statement busy in native code within 1 s for the session, which goes on with a new worker', async () => {
    const session = await open();
    const running = settle(session.execute(LONG_AGGREGATE, options()));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const started = performance.now();
    await sqliteDescriptor.cancel(session, () => Promise.reject(new Error('unused')));
    expect(await running).toMatchObject({ code: 'CANCELLED' });
    expect(await count(session, 'SELECT 8')).toBe(8);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('rolls back an open transaction, says so in a notice, and reports idle', async () => {
    const file = seedFile('CREATE TABLE t (a)');
    const session = await open(file);
    await session.execute('BEGIN', options());
    await session.execute('INSERT INTO t VALUES (1)', options());
    expect(session.transactionState()).toBe('active');
    const notices: string[] = [];
    const worker = session.worker;
    const running = settle(session.execute(ENDLESS_ROWS, options({ onNotice: (m) => notices.push(m) })));
    await new Promise((resolve) => setTimeout(resolve, 200));
    await sqliteDescriptor.cancel(session, () => Promise.reject(new Error('unused')));
    expect(await running).toMatchObject({ code: 'CANCELLED' });
    expect(notices).toEqual([expect.stringMatching(/transaction was rolled back/i)]);
    expect(session.transactionState()).toBe('idle');
    await worker?.exited;
    expect(await count(session, 'SELECT count(*) FROM t')).toBe(0);
  });

  it('never commits a write it cancelled, even one still running in native code', async () => {
    const file = seedFile('CREATE TABLE t (a)');
    const session = await open(file);
    const worker = session.worker;
    const running = settle(
      session.execute(
        'INSERT INTO t WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n LIMIT 3000000) SELECT x FROM n',
        options(),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    await sqliteDescriptor.cancel(session, () => Promise.reject(new Error('unused')));
    expect(await running).toMatchObject({ code: 'CANCELLED' });
    await worker?.exited;
    expect(await count(session, 'SELECT count(*) FROM t')).toBe(0);
  });

  it('cancels through the execute signal too', async () => {
    const session = await open();
    const controller = new AbortController();
    const running = settle(session.execute(ENDLESS_ROWS, options({ signal: controller.signal })));
    await new Promise((resolve) => setTimeout(resolve, 100));
    controller.abort();
    expect(await running).toMatchObject({ code: 'CANCELLED' });
    expect(await count(session, 'SELECT 9')).toBe(9);
  });

  it('does nothing when no statement is running, keeping the transaction', async () => {
    const session = await open();
    await session.execute('BEGIN', options());
    const before = session.backendId;
    await sqliteDescriptor.cancel(session, () => Promise.reject(new Error('unused')));
    expect(session.backendId).toBe(before);
    expect(session.transactionState()).toBe('active');
  });

  it('cancels a statement that is still waiting for its new worker after an earlier cancel', async () => {
    const session = await open();
    const first = settle(session.execute(ENDLESS_ROWS, options()));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await sqliteDescriptor.cancel(session, () => Promise.reject(new Error('unused')));
    expect(await first).toMatchObject({ code: 'CANCELLED' });
    // The worker is gone; this call has to start a new one, and the cancel lands while it does.
    const second = settle(session.execute(ENDLESS_ROWS, options()));
    await sqliteDescriptor.cancel(session, () => Promise.reject(new Error('unused')));
    expect(await second).toMatchObject({ code: 'CANCELLED' });
    expect(await count(session, 'SELECT 3')).toBe(3);
  });

  it('starts one worker for calls that arrive together after a cancel', async () => {
    const session = await open();
    const first = settle(session.execute(ENDLESS_ROWS, options()));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await sqliteDescriptor.cancel(session, () => Promise.reject(new Error('unused')));
    await first;
    await Promise.all([session.execute('BEGIN', options()), session.execute('SELECT 1', options())]);
    expect(session.transactionState()).toBe('active');
    await session.execute('ROLLBACK', options());
  });

  it('rejects a session that is not SQLite with INVALID_INPUT', async () => {
    await expect(
      sqliteDescriptor.cancel({} as never, () => Promise.reject(new Error('unused'))),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});
