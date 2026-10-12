import type { ConsoleEntry } from '@suite/contracts';
import { createFakeDriver, type DriverSession, type ExecuteOptions } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { createManagedSession } from '../../src/runtime/managed-session';
import { recordingEvents } from './fakes';

const params = {
  host: null,
  port: null,
  socketPath: null,
  user: 'alice',
  password: 'pw',
  database: 'postgres',
  file: null,
  ssl: { mode: 'disable' as const, ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'App',
  connectTimeoutMs: 1000,
  statementTimeoutMs: null,
};

function opts(rows: unknown[][] = []): ExecuteOptions & { origin: 'editor' } {
  return {
    origin: 'editor',
    signal: new AbortController().signal,
    batchSize: 100,
    onColumns: () => undefined,
    onRows: (batch) => {
      rows.push(...batch);
      return Promise.resolve();
    },
  };
}

async function setup(key: 'tab:t1' | 'meta' = 'tab:t1') {
  const fake = createFakeDriver();
  const events = recordingEvents();
  const connect = (): Promise<DriverSession> => fake.descriptor.connect(params, new AbortController().signal);
  const first = await connect();
  const session = createManagedSession({
    connectionId: 'conn-1',
    key,
    database: 'postgres',
    driver: first,
    connect,
    events,
  });
  const entries = () => events.of('console.entry').map((e) => e.payload as ConsoleEntry);
  return { fake, events, session, entries };
}

describe('managed session', () => {
  it('records one console.entry per statement with origin, duration, status and row counts', async () => {
    const { session, entries } = await setup();
    const rows: unknown[][] = [];
    const result = await session.execute('SELECT 1 AS a', opts(rows));
    expect(result.returnedRows).toBe(true);
    expect(rows).toHaveLength(1);
    expect(entries()).toEqual([
      expect.objectContaining({
        connectionId: 'conn-1',
        sessionKey: 'tab:t1',
        origin: 'editor',
        sql: 'SELECT 1 AS a',
        status: 'ok',
        rowCount: 1,
        rowsAffected: null,
        error: null,
        durationMs: expect.any(Number) as number,
        startedAt: expect.any(String) as string,
      }),
    ]);
  });

  it('records errors and cancellations, and rejects with an FtError', async () => {
    const { session, entries } = await setup();
    await expect(session.execute('NONSENSE', opts())).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    const controller = new AbortController();
    controller.abort();
    await expect(session.execute('SELECT 1', { ...opts(), signal: controller.signal })).rejects.toMatchObject(
      {
        code: 'CANCELLED',
      },
    );
    expect(entries().map((e) => [e.status, e.error !== null])).toEqual([
      ['error', true],
      ['cancelled', true],
    ]);
  });

  it('wraps an unknown driver error without leaking its text', async () => {
    const { session, fake } = await setup();
    const driver = (session as unknown as { driver: DriverSession }).driver;
    driver.execute = () => Promise.reject(new Error('password=hunter2 exploded'));
    void fake;
    const failure = session.execute('SELECT 1', opts());
    await expect(failure).rejects.toMatchObject({ code: 'INTERNAL' });
    await expect(failure).rejects.not.toThrow(/hunter2/);
  });

  it('records introspection with origin app', async () => {
    const { session, entries } = await setup('meta');
    const names = await session.introspect('List databases', (i) => i.databases());
    expect(names).toEqual(['postgres']);
    expect(entries()).toEqual([
      expect.objectContaining({ origin: 'app', sessionKey: 'meta', sql: '-- List databases', status: 'ok' }),
    ]);
  });

  it('records database and schema switches with origin app (SQL-12)', async () => {
    const { session, entries } = await setup();
    Object.assign(session.driver, { useDatabase: () => Promise.resolve() });
    await session.useDatabase('shop');
    await session.setSchema('public');
    expect(entries()).toEqual([
      expect.objectContaining({
        origin: 'app',
        sessionKey: 'tab:t1',
        sql: '-- Use database shop',
        status: 'ok',
      }),
      expect.objectContaining({
        origin: 'app',
        sessionKey: 'tab:t1',
        sql: '-- Set schema public',
        status: 'ok',
      }),
    ]);
  });

  it('records a failed switch as an error entry', async () => {
    const { session, entries } = await setup();
    await expect(session.useDatabase('shop')).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(entries()).toEqual([
      expect.objectContaining({ origin: 'app', sql: '-- Use database shop', status: 'error' }),
    ]);
  });

  it('is busy while a statement runs, and runs concurrent statements one after the other', async () => {
    const { session } = await setup();
    const order: string[] = [];
    const first = session.execute('SELECT fake_sleep(0.02)', opts()).then(() => order.push('first'));
    expect(session.state().busy).toBe(true);
    const second = session.execute('SELECT 2 AS b', opts()).then(() => order.push('second'));
    await Promise.all([first, second]);
    expect(order).toEqual(['first', 'second']);
    expect(session.state().busy).toBe(false);
  });

  it('follows the driver’s transaction state', async () => {
    const { session } = await setup();
    expect(session.state()).toMatchObject({ transaction: 'idle', open: true, sessionKey: 'tab:t1' });
    await session.execute('BEGIN', opts());
    expect(session.state().transaction).toBe('active');
    expect(session.isIdle()).toBe(false);
    await session.execute('COMMIT', opts());
    expect(session.state().transaction).toBe('idle');
    expect(session.isIdle()).toBe(true);
  });

  it('reconnects an idle session whose connection dropped, on next use', async () => {
    const { session, fake } = await setup();
    fake.server.dropAllSessions();
    await expect(session.execute('SELECT 1 AS a', opts())).resolves.toMatchObject({ returnedRows: true });
  });

  it('reports CONNECTION_LOST (transaction rolled back) for a session lost inside a transaction', async () => {
    const { session, fake } = await setup();
    await session.execute('BEGIN', opts());
    fake.server.dropAllSessions();
    await expect(session.execute('SELECT 1', opts())).rejects.toMatchObject({
      code: 'CONNECTION_LOST',
      message: expect.stringContaining('transaction rolled back') as string,
    });
    // The loss was reported once; the next statement gets a fresh connection.
    await expect(session.execute('SELECT 1 AS a', opts())).resolves.toMatchObject({ returnedRows: true });
  });

  it('never re-sends a statement that fails mid-flight with a lost connection', async () => {
    const { session, fake } = await setup();
    const sent: string[] = [];
    fake.server.failures.execute = (sql) => (sent.push(sql), null);
    const running = session.execute('SELECT fake_sleep(0.05)', opts());
    await new Promise((resolve) => setTimeout(resolve, 10));
    fake.server.dropAllSessions();
    await expect(running).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
    expect(sent).toEqual(['SELECT fake_sleep(0.05)']);
  });

  it('closes, rolling back or committing first', async () => {
    const { session, fake } = await setup();
    await session.execute('BEGIN', opts());
    const sent: string[] = [];
    fake.server.failures.execute = (sql) => (sent.push(sql), null);
    await session.close('rollback');
    expect(sent).toEqual(['ROLLBACK']);
    expect(session.state()).toMatchObject({ open: false, transaction: 'idle' });
    expect(fake.server.openSessions()).toBe(0);
  });
});
