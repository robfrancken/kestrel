import type { DriverSession } from '@suite/driver-api';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { cancelClickhouse } from '../src/cancel';
import { fakeClickhouse, rowsReply, type FakeCall } from './support/fake-clickhouse';
import { collect, connected } from './sessions';

// Plan §2.9 (Review Focus 6): cancel and the statement timeout abort the request, which stops a read on the server,
// and send KILL QUERY by the statement's own id, which a write needs.

const SLOW_WRITE = 'INSERT INTO t SELECT sleepEachRow(1) FROM numbers(30) SETTINGS max_block_size = 1';
const isKill = (call: FakeCall) => call.sql.startsWith('KILL QUERY');
const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(() => vi.useRealTimers());

describe('cancel', () => {
  it('aborts the write in flight and kills it by its query id, with nothing of the session’s state (Review Focus 6)', async () => {
    const fake = fakeClickhouse({ answer: (call) => (call.sql === SLOW_WRITE ? { hang: true } : null) });
    const session = await connected(fake, { database: 'db', options: { settings: 'max_threads=2' } });
    await session.execute('SET readonly = 1', collect());
    session.state.readOnly = false;
    const started = Date.now();
    const running = session.execute(SLOW_WRITE, collect());
    await tick();
    const write = fake.calls.find((call) => call.sql === SLOW_WRITE);
    await cancelClickhouse(session);
    await expect(running).rejects.toMatchObject({
      code: 'CANCELLED',
      message:
        'Cancelled. ClickHouse stops a read at once; a write that already changed data keeps what it wrote.',
    });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(write?.signal?.aborted).toBe(true);
    const kill = fake.calls.find(isKill);
    expect(kill?.sql).toBe(`KILL QUERY WHERE query_id = '${write?.url.searchParams.get('query_id')}' ASYNC`);
    expect(kill?.settings).toEqual({});
    // The next statement works.
    await expect(session.execute('SELECT 1', collect())).resolves.toMatchObject({ returnedRows: true });
  });

  it('stops through the statement’s own signal too', async () => {
    const fake = fakeClickhouse({ answer: (call) => (call.sql === 'SELECT 42' ? { hang: true } : null) });
    const session = await connected(fake);
    const controller = new AbortController();
    const running = session.execute('SELECT 42', collect({ signal: controller.signal }));
    await tick();
    controller.abort();
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(fake.calls.filter(isKill)).toHaveLength(1);
  });

  it('gives up a kill that hangs after connectTimeoutMs', async () => {
    const fake = fakeClickhouse({
      answer: (call) => (call.sql === 'SELECT 42' || isKill(call) ? { hang: true } : null),
    });
    const session = await connected(fake, { connectTimeoutMs: 50 });
    const running = session.execute('SELECT 42', collect());
    // The statement rejects as soon as the stop lands, while the kill still hangs: handled from now on.
    const stopped = expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    await tick();
    const started = Date.now();
    await cancelClickhouse(session);
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
    expect(Date.now() - started).toBeLessThan(1000);
    await stopped;
    expect(fake.calls.find(isKill)?.signal?.aborted).toBe(true);
  });

  it('refuses a session that isn’t ClickHouse’s', async () => {
    await expect(cancelClickhouse({} as DriverSession)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('a statement that fails or is stopped (review of #511, L1 and L2)', () => {
  it('rejects at once, and lets a slow kill finish in the background', async () => {
    const fake = fakeClickhouse({
      answer: (call) => (call.sql === 'SELECT 42' || isKill(call) ? { hang: true } : null),
    });
    const session = await connected(fake, { connectTimeoutMs: 2000 });
    const controller = new AbortController();
    const running = session.execute('SELECT 42', collect({ signal: controller.signal }));
    await tick();
    const started = Date.now();
    controller.abort();
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(Date.now() - started).toBeLessThan(1000);
    const kill = fake.calls.find(isKill);
    expect(kill?.signal?.aborted).toBe(false);
  });

  it('kills a write the driver stopped reading because its answer was wrong (a value, the format)', async () => {
    const fake = fakeClickhouse({
      answer: (call) =>
        call.sql.startsWith('INSERT INTO t SELECT')
          ? { lines: [{ meta: [{ name: 'd', type: 'Decimal(9, 2)' }] }, { row: [1.1] }], pauseMs: 5 }
          : call.sql === 'SELECT 1 FORMAT CSV'
            ? { chunks: ['1\n'], headers: { 'x-clickhouse-format': 'CSV' } }
            : null,
    });
    const session = await connected(fake);
    await expect(session.execute('INSERT INTO t SELECT d FROM s', collect())).rejects.toMatchObject({
      code: 'QUERY_ERROR',
    });
    await expect(session.execute('SELECT 1 FORMAT CSV', collect())).rejects.toMatchObject({
      code: 'QUERY_ERROR',
    });
    await vi.waitFor(() => expect(fake.calls.filter(isKill)).toHaveLength(2));
    const ids = fake.calls.filter((c) => !isKill(c)).map((c) => c.url.searchParams.get('query_id'));
    for (const kill of fake.calls.filter(isKill))
      expect(ids.some((id) => kill.sql.includes(String(id)))).toBe(true);
  });

  it('kills nothing when the server reported the error: the statement has ended there', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake);
    fake.replyNext({ error: { code: 60, message: 'Unknown table t' } });
    await expect(session.execute('INSERT INTO t SELECT 1', collect())).rejects.toMatchObject({
      code: 'QUERY_ERROR',
    });
    fake.replyNext({
      lines: [{ meta: [] }, { exception: 'Code: 241. DB::Exception: Memory limit (MEMORY_LIMIT_EXCEEDED)' }],
    });
    await expect(session.execute('SELECT 1', collect())).rejects.toMatchObject({ engineCode: '241' });
    await tick(20);
    expect(fake.calls.filter(isKill)).toHaveLength(0);
  });
});

describe('the statement timeout', () => {
  it('stops the statement at its timeout with TIMEOUT, and sends max_execution_time', async () => {
    const fake = fakeClickhouse({ answer: (call) => (call.sql === 'SELECT 42' ? { hang: true } : null) });
    const session = await connected(fake, { statementTimeoutMs: 1000 });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const running = session.execute('SELECT 42', collect());
    const outcome = running.then(
      () => null,
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(999);
    expect(fake.calls.filter(isKill)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toMatchObject({ code: 'TIMEOUT', retryable: true });
    await vi.waitFor(() => expect(fake.calls.filter(isKill)).toHaveLength(1));
    expect(fake.calls.find((call) => call.sql === 'SELECT 42')?.settings.max_execution_time).toBe('1');
  });

  it('stops it while onRows is pending too', async () => {
    const fake = fakeClickhouse({
      answer: (call) => (call.sql === 'SELECT 42' ? rowsReply([['n', 'UInt8']], [[1], [2], [3]]) : null),
    });
    const session = await connected(fake, { statementTimeoutMs: 1000 });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const outcome = session
      .execute('SELECT 42', collect({ batchSize: 1, onRows: () => new Promise<void>(() => undefined) }))
      .then(
        () => null,
        (e: unknown) => e,
      );
    await vi.advanceTimersByTimeAsync(1000);
    expect(await outcome).toMatchObject({ code: 'TIMEOUT' });
  });
});
