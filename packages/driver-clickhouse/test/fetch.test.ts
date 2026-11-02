import { afterEach, describe, expect, it, vi } from 'vitest';

import { openClient } from '../src/client';
import { connectClickhouse } from '../src/connect';
import { endpointOf } from '../src/endpoint';
import { clickhouseError } from '../src/errors';
import { chFetch, MAX_ERROR_BYTES, MAX_LINE_BYTES } from '../src/fetch';
import { fakeClickhouse } from './support/fake-clickhouse';
import { params, PASSWORD, signal } from './support/params';

// Plan §2.3: the fetch client-web gets. Every request goes through ConnectParams.fetch only, to the base URL only, with
// an Authorization header from the UTF-8 bytes of the credentials (Review Focus 7), and with caps on what an answer
// may hold.

const BASE = new URL('https://db.example.test:8443/');
const AUTH = { user: 'suite', password: PASSWORD };
const ok = (): Promise<Response> => Promise.resolve(new Response('{}'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const decodeBasic = (header: string | null): string =>
  Buffer.from((header ?? '').replace(/^Basic /, ''), 'base64').toString('utf8');

describe('chFetch', () => {
  it('sends through ConnectParams.fetch only, with method, headers, body and signal and nothing else', async () => {
    const sent = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(ok);
    const global = vi.fn(ok);
    vi.stubGlobal('fetch', global);
    const controller = new AbortController();
    const send = chFetch(sent, BASE, () => null, AUTH);
    await send('https://db.example.test:8443/?query_id=x', {
      method: 'POST',
      body: 'SELECT 1',
      headers: { 'X-Test': '1' },
      keepalive: true,
      signal: controller.signal,
    });
    expect(global).not.toHaveBeenCalled();
    const [url, init] = sent.mock.calls[0] ?? [];
    expect(url).toBe('https://db.example.test:8443/?query_id=x');
    expect(Object.keys(init ?? {}).sort()).toEqual(['body', 'headers', 'method', 'signal']);
    expect(init?.body).toBe('SELECT 1');
    expect(new Headers(init?.headers).get('x-test')).toBe('1');
    controller.abort();
    expect(init?.signal?.aborted).toBe(true);
  });

  it('adds the connect’s signal while connecting', async () => {
    const sent = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(ok);
    const connecting = new AbortController();
    await chFetch(sent, BASE, () => connecting.signal, AUTH)(BASE.href, { body: 'x' });
    connecting.abort();
    expect(sent.mock.calls[0]?.[1].signal?.aborted).toBe(true);
  });

  it('refuses any other address before ConnectParams.fetch sees it, and names none of it', async () => {
    const sent = vi.fn(ok);
    const send = chFetch(sent, BASE, () => null, AUTH);
    for (const url of [
      'https://evil.example.test:8443/',
      'http://db.example.test:8443/',
      'https://db.example.test:9443/',
      'https://db.example.test:8443/other',
      'https://u:p@db.example.test:8443/',
      'http://127.0.0.1:8123/',
    ]) {
      const error = await send(url, { body: 'x' }).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toMatchObject({ code: 'CONNECTION_REFUSED' });
      expect(JSON.stringify(error) + String((error as Error).message)).not.toContain('example');
    }
    expect(sent).not.toHaveBeenCalled();
  });

  it('builds Authorization from UTF-8, replacing the client’s own header (Review Focus 7)', async () => {
    const sent = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(ok);
    const send = chFetch(sent, BASE, () => null, { user: 'suite', password: 'pä€🔑' });
    await expect(
      send(BASE.href, { body: 'x', headers: { Authorization: 'Basic ZGVmYXVsdDo=' } }),
    ).resolves.toBeInstanceOf(Response);
    const headers = new Headers(sent.mock.calls[0]?.[1].headers);
    expect(decodeBasic(headers.get('authorization'))).toBe('suite:pä€🔑');
    expect(headers.get('authorization')).not.toContain(',');
  });

  it(
    'errors a streamed body at one line over 64 MB, and passes any number of shorter lines',
    { timeout: 60_000 },
    async () => {
      const big = new Uint8Array(1024 * 1024).fill(0x61);
      const body = (lines: boolean) =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (let i = 0; i <= MAX_LINE_BYTES / big.length; i++)
              controller.enqueue(lines ? big.map((b, j) => (j === 0 ? 0x0a : b)) : big);
            controller.close();
          },
        });
      const reply = (lines: boolean) => () => Promise.resolve(new Response(body(lines)));
      const long = await chFetch(reply(false), BASE, () => null, AUTH)(BASE.href, { body: 'x' });
      await expect(long.arrayBuffer()).rejects.toMatchObject({ code: 'QUERY_ERROR' });
      const many = await chFetch(reply(true), BASE, () => null, AUTH)(BASE.href, { body: 'x' });
      expect((await many.arrayBuffer()).byteLength).toBeGreaterThan(MAX_LINE_BYTES);
    },
  );

  it('cuts an error’s body at 1 MiB, and reads no further', async () => {
    let pulls = 0;
    let cancelled = false;
    const chunk = new TextEncoder().encode('z'.repeat(256 * 1024));
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (++pulls > 20) controller.close();
          else controller.enqueue(chunk);
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const sent = () =>
      Promise.resolve(new Response(body, { status: 500, headers: { 'x-clickhouse-exception-code': '60' } }));
    const response = await chFetch(sent, BASE, () => null, AUTH)(BASE.href, { body: 'x' });
    expect((await response.arrayBuffer()).byteLength).toBe(MAX_ERROR_BYTES);
    expect(cancelled).toBe(true);
    expect(pulls).toBeLessThan(10);
  });

  it('turns an answer that isn’t ClickHouse’s into an error by its status', async () => {
    const answer = (status: number) => () => Promise.resolve(new Response('<html>proxy</html>', { status }));
    for (const [status, code] of [
      [401, 'AUTH_FAILED'],
      [403, 'AUTH_FAILED'],
      [502, 'CONNECTION_REFUSED'],
    ] as const)
      await expect(
        chFetch(answer(status), BASE, () => null, AUTH)(BASE.href, { body: 'x' }),
      ).rejects.toMatchObject({
        code,
      });
  });
});

describe('through client-web', () => {
  it('a 500 with a 5 MiB body reaches the client cut, and its error still parses', async () => {
    const fake = fakeClickhouse();
    fake.replyNext({
      error: { code: 60, message: `Unknown table x ${'z'.repeat(5 * 1024 * 1024)}`, type: 'UNKNOWN_TABLE' },
    });
    const p = params({ fetch: fake.fetch });
    const client = openClient(p, endpointOf(p), () => null);
    const error = await client
      .exec('SELECT 1', { queryId: crypto.randomUUID(), settings: {}, signal: signal() })
      .then(
        () => null,
        (e: unknown) => clickhouseError(e, { sql: null, password: null }),
      );
    expect(error).toMatchObject({ code: 'QUERY_ERROR', engineCode: '60' });
    expect(error?.message.startsWith('Unknown table x zzz')).toBe(true);
    expect(error?.message.length).toBeLessThan(MAX_ERROR_BYTES);
  });

  it('puts no password in any URL it sends', async () => {
    const fake = fakeClickhouse();
    await (await connectClickhouse(params({ fetch: fake.fetch }), signal())).close();
    expect(fake.calls.length).toBeGreaterThan(0);
    for (const call of fake.calls) {
      expect(call.url.href).not.toContain(PASSWORD);
      expect(call.url.username + call.url.password).toBe('');
      expect(decodeBasic(call.headers.get('authorization'))).toBe(`suite:${PASSWORD}`);
    }
  });

  it('connects with a password outside Latin-1 (Review Focus 7)', async () => {
    const fake = fakeClickhouse();
    const session = await connectClickhouse(params({ fetch: fake.fetch, password: 'pä€🔑' }), signal());
    expect(decodeBasic(fake.calls[0]?.headers.get('authorization') ?? null)).toBe('suite:pä€🔑');
    await session.close();
  });

  it('refuses to connect without ConnectParams.fetch, and never calls the global fetch', async () => {
    const global = vi.fn(ok);
    vi.stubGlobal('fetch', global);
    const rest = params();
    delete rest.fetch;
    await expect(connectClickhouse(rest, signal())).rejects.toMatchObject({ code: 'INTERNAL' });
    expect(global).not.toHaveBeenCalled();
  });
});
