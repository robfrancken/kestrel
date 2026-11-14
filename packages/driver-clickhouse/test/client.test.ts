import { ClickHouseLogLevel, createClient } from '@clickhouse/client-web';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LARGEST_TIMER_MS, openClient } from '../src/client';
import { endpointOf } from '../src/endpoint';
import { fakeClickhouse, rowsReply } from './support/fake-clickhouse';
import { params, PASSWORD, signal } from './support/params';

// Plan §2.1: the wrapper around client-web. The SQL is the body; the query id, the settings and the parameters are URL
// parameters; the credentials are chFetch's header only; and the client neither times out on its own, compresses,
// nor logs to the console.

vi.mock('@clickhouse/client-web', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clickhouse/client-web')>();
  return { ...actual, createClient: vi.fn(actual.createClient) };
});

afterEach(() => vi.restoreAllMocks());

const clientOf = (fake = fakeClickhouse()) => {
  const p = params({ fetch: fake.fetch });
  return { fake, client: openClient(p, endpointOf(p), () => null) };
};

describe('openClient', () => {
  it('sends the SQL as the body, and the query id, settings and parameters as URL parameters', async () => {
    const { fake, client } = clientOf();
    const id = crypto.randomUUID();
    const answer = await client.exec('SELECT {p1:Int64}', {
      queryId: id,
      settings: { database: 'db', max_threads: '2' },
      params: { p1: '42' },
      role: 'analyst',
      signal: signal(),
    });
    await answer.body.cancel();
    const [call] = fake.calls;
    expect(call?.method).toBe('POST');
    expect(call?.body).toBe('SELECT {p1:Int64}');
    expect(call?.url.searchParams.get('query_id')).toBe(id);
    expect(call?.settings).toMatchObject({
      database: 'db',
      max_threads: '2',
      param_p1: '42',
      role: 'analyst',
    });
    expect(call?.headers.get('authorization')).toBe(
      `Basic ${Buffer.from(`suite:${PASSWORD}`).toString('base64')}`,
    );
    expect(answer.format).toBe('JSONCompactEachRowWithProgress');
  });

  it('gives the client the largest timer, no compression, no credentials and no console logging', async () => {
    const warn = vi.spyOn(console, 'warn');
    const error = vi.spyOn(console, 'error');
    const log = vi.spyOn(console, 'log');
    const info = vi.spyOn(console, 'info');
    const fake = fakeClickhouse();
    fake.replyNext({ error: { code: 60, message: 'Unknown table x' } });
    fake.replyNext({ reject: new TypeError('fetch failed') });
    const { client } = clientOf(fake);
    const config = vi.mocked(createClient).mock.calls.at(-1)?.[0];
    expect(config).toMatchObject({
      request_timeout: LARGEST_TIMER_MS,
      compression: { request: false, response: false },
      log: { level: ClickHouseLogLevel.OFF },
    });
    expect(config).not.toHaveProperty('username');
    expect(config).not.toHaveProperty('password');
    for (let i = 0; i < 2; i++)
      await expect(
        client.exec('SELECT 1', { queryId: crypto.randomUUID(), settings: {}, signal: signal() }),
      ).rejects.toBeTruthy();
    for (const spy of [warn, error, log, info]) expect(spy).not.toHaveBeenCalled();
  });

  it('gives each request its own abort signal: aborting one leaves the other running', async () => {
    const fake = fakeClickhouse({
      answer: () => ({ ...rowsReply([['n', 'UInt8']], [[1], [2]]), pauseMs: 20 }),
    });
    const { client } = clientOf(fake);
    const first = new AbortController();
    const [a, b] = await Promise.all([
      client.exec('SELECT 1', { queryId: crypto.randomUUID(), settings: {}, signal: first.signal }),
      client.exec('SELECT 2', { queryId: crypto.randomUUID(), settings: {}, signal: signal() }),
    ]);
    expect(fake.calls[0]?.signal).not.toBe(fake.calls[1]?.signal);
    first.abort();
    expect(fake.calls[0]?.signal?.aborted).toBe(true);
    expect(fake.calls[1]?.signal?.aborted).toBe(false);
    await expect(new Response(a.body).text()).rejects.toBeTruthy();
    await expect(new Response(b.body).text()).resolves.toContain('"row":[2]');
  });

  it('kills a query by the driver’s own id, with no session state', async () => {
    const { fake, client } = clientOf();
    const id = crypto.randomUUID();
    await client.kill(id, signal());
    expect(fake.calls[0]?.sql).toBe(`KILL QUERY WHERE query_id = '${id}' ASYNC`);
    expect(fake.calls[0]?.settings).toEqual({});
    await expect(client.kill("x' OR 1 --", signal())).rejects.toMatchObject({ code: 'INTERNAL' });
    expect(fake.calls).toHaveLength(1);
  });
});
