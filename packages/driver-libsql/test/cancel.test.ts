import type { DriverSession } from '@suite/driver-api';
import { afterEach, describe, expect, it } from 'vitest';

import { libsqlDescriptor } from '../src';
import { createFakeSqld, fakeSleepSql, type FakeSqld } from './support/fake-sqld';
import { params, signal, TOKEN } from './support/params';

// Cancel and the statement timeout (plan §2.6): Hrana has no cancel, so they abort the request in flight. The session
// then runs its next statement on a new stream.

let fake: FakeSqld;
const sessions: DriverSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  fake.close();
});

async function open(overrides: Parameters<typeof params>[1] = {}): Promise<DriverSession> {
  fake = createFakeSqld({ token: TOKEN });
  const session = await libsqlDescriptor.connect(params(fake, overrides), signal());
  sessions.push(session);
  return session;
}

const execute = (session: DriverSession, sql: string, abort?: AbortSignal) =>
  session.execute(sql, {
    signal: abort ?? signal(),
    batchSize: 100,
    onColumns: () => undefined,
    onRows: () => Promise.resolve(),
  });

describe('cancel', () => {
  it('ends a running statement within 1 s, says the server may finish it, and the session goes on', async () => {
    const session = await open();
    const running = execute(session, fakeSleepSql(30_000)).then(
      () => null,
      (e: unknown) => e,
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    const started = performance.now();
    await libsqlDescriptor.cancel(session, () => Promise.reject(new Error('no auxiliary session')));
    const error = await running;
    expect(performance.now() - started).toBeLessThan(1000);
    expect(error).toMatchObject({ code: 'CANCELLED' });
    expect(String((error as Error).message)).toMatch(/server may still finish/);
    await expect(execute(session, 'SELECT 1')).resolves.toMatchObject({ returnedRows: true });
  });

  it('ends a statement whose signal aborts', async () => {
    const session = await open();
    const controller = new AbortController();
    const running = execute(session, fakeSleepSql(30_000), controller.signal);
    setTimeout(() => controller.abort(), 100);
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('times a statement out after statementTimeoutMs', async () => {
    const session = await open({ statementTimeoutMs: 200 });
    await expect(execute(session, fakeSleepSql(30_000))).rejects.toMatchObject({ code: 'TIMEOUT' });
    await expect(execute(session, 'SELECT 1')).resolves.toMatchObject({ returnedRows: true });
  });

  it('ends the session when it cancels a statement inside a transaction, so the core reconnects', async () => {
    // The server keeps the transaction and its write lock until it drops the stream: nothing may run on it now.
    const session = await open();
    await execute(session, 'BEGIN');
    const running = execute(session, fakeSleepSql(30_000));
    setTimeout(() => void libsqlDescriptor.cancel(session, () => Promise.reject(new Error('none'))), 100);
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(session.transactionState()).toBe('idle');
    expect(session.isAlive()).toBe(false);
    await expect(execute(session, 'SELECT 1')).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
  });

  it('ends the session when the statement timeout fires inside a transaction', async () => {
    const session = await open({ statementTimeoutMs: 200 });
    await execute(session, 'BEGIN');
    await expect(execute(session, fakeSleepSql(30_000))).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(session.transactionState()).toBe('idle');
    expect(session.isAlive()).toBe(false);
  });

  it('refuses to cancel another driver’s session', async () => {
    await open();
    const other = { server: { version: '', versionNumber: null, flavor: null } } as unknown as DriverSession;
    await expect(
      libsqlDescriptor.cancel(other, () => Promise.reject(new Error('none'))),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });
});
