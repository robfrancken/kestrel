import type { CellValue } from '@suite/contracts';
import type { ConnectParams, DriverSession, ExecuteOptions } from '@suite/driver-api';
import { afterEach, describe, expect, it } from 'vitest';

import { connectMysql, type MysqlSession } from '../src/connect';
import { mariadbDescriptor, mysqlDescriptor } from '../src/descriptor';
import { params, SERVERS, type TestServer } from './servers';

// WP 1.2 items 7 and 8 against the Docker servers: KILL QUERY through an auxiliary session, the execute signal,
// and statement timeouts. MySQL returns 1 from an interrupted bare SLEEP() instead of an error, so these tests
// prove the driver still reports CANCELLED there.

const options = (rows: CellValue[][] = [], signal = new AbortController().signal): ExecuteOptions => ({
  signal,
  batchSize: 100,
  onColumns: () => undefined,
  onRows: (batch) => {
    rows.push(...batch);
    return Promise.resolve();
  },
});

/** A query that does real work for many seconds on every server, so a timeout interrupts it with an error. */
const HEAVY =
  'SELECT COUNT(*) FROM information_schema.columns a, information_schema.columns b, information_schema.columns c';

describe.each(SERVERS)('cancel: $label', (server: TestServer) => {
  const descriptor = server.flavor === 'mariadb' ? mariadbDescriptor : mysqlDescriptor;
  const opened: DriverSession[] = [];
  const connect = async (overrides: Partial<ConnectParams> = {}): Promise<MysqlSession> => {
    const session = await connectMysql(
      params(server, overrides),
      new AbortController().signal,
      server.flavor,
    );
    opened.push(session);
    return session;
  };
  const scalar = async (session: DriverSession, sql: string): Promise<CellValue | undefined> => {
    const rows: CellValue[][] = [];
    await session.execute(sql, options(rows));
    return rows[0]?.[0];
  };
  afterEach(async () => {
    await Promise.all(opened.splice(0).map((s) => s.close().catch(() => undefined)));
  });

  it('stops SELECT SLEEP(30) within 1 s with CANCELLED and keeps the session usable', async () => {
    const session = await connect();
    const running = session.execute('SELECT SLEEP(30)', options()).then(
      () => null,
      (error: unknown) => error,
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    const started = performance.now();
    await descriptor.cancel(session, () => connect());
    const error = await running;
    expect(performance.now() - started).toBeLessThan(1000);
    expect(error).toMatchObject({ code: 'CANCELLED' });
    expect(Number(await scalar(session, 'SELECT 1'))).toBe(1);
  });

  it('closes the auxiliary session', async () => {
    const session = await connect();
    let aux: DriverSession | null = null;
    await descriptor.cancel(session, async () => (aux = await connect()));
    expect(aux).not.toBeNull();
    expect((aux as DriverSession | null)?.isAlive()).toBe(false);
  });

  it('does nothing to an idle session, and its next statement runs normally', async () => {
    const session = await connect();
    await descriptor.cancel(session, () => connect());
    expect(Number(await scalar(session, 'SELECT SLEEP(0.2)'))).toBe(0);
  });

  it('rejects with CANCELLED when the execute signal aborts', async () => {
    const session = await connect();
    const controller = new AbortController();
    const running = session
      .execute('SELECT SLEEP(30)', options([], controller.signal))
      .catch((e: unknown) => e);
    await new Promise((resolve) => setTimeout(resolve, 200));
    controller.abort();
    await descriptor.cancel(session, () => connect());
    expect(await running).toMatchObject({ code: 'CANCELLED' });
  });

  it('rejects at once with CANCELLED when the signal is already aborted', async () => {
    const session = await connect();
    const controller = new AbortController();
    controller.abort();
    await expect(session.execute('SELECT 1', options([], controller.signal))).rejects.toMatchObject({
      code: 'CANCELLED',
    });
    expect(Number(await scalar(session, 'SELECT 1'))).toBe(1);
  });

  it('maps the statement timeout to TIMEOUT', async () => {
    const session = await connect({ statementTimeoutMs: 300 });
    const started = performance.now();
    const error = await session.execute(HEAVY, options()).catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: 'TIMEOUT',
      engineCode: server.flavor === 'mariadb' ? '1969' : '3024',
    });
    expect(performance.now() - started).toBeLessThan(5000);
    expect(Number(await scalar(session, 'SELECT 1'))).toBe(1);
  });
});
