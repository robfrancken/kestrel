import { afterEach, describe, expect, it, vi } from 'vitest';

import { libsqlDescriptor } from '../src';
import { hranaFetch, MAX_RESPONSE_BYTES } from '../src/fetch';
import { createFakeSqld, type FakeSqld } from './support/fake-sqld';
import { params, signal, TOKEN } from './support/params';

// The fetch hrana-client sends every request through (plan §2.4, ROB-179): only to the base URL's origin, through
// ConnectParams.fetch, with the namespace header, the session's abort signal and a cap on the answer's size.

const BASE = new URL('https://db.example.test/');
const ok = (): Promise<Response> => Promise.resolve(new Response('{}'));

let fake: FakeSqld | null = null;
afterEach(() => {
  fake?.close();
  fake = null;
  vi.unstubAllGlobals();
});

describe('hranaFetch', () => {
  it('sends through ConnectParams.fetch only, with the namespace, the token header and the signal', async () => {
    const sent = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(ok);
    const global = vi.fn(ok);
    vi.stubGlobal('fetch', global);
    const controller = new AbortController();
    const send = hranaFetch(sent, BASE, 'tenant_1', () => controller.signal);
    await send(
      new Request('https://db.example.test/v2/pipeline', {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}` },
        body: '{"requests":[]}',
      }),
    );
    expect(global).not.toHaveBeenCalled();
    const [url, init] = sent.mock.calls[0] ?? [];
    expect(url).toBe('https://db.example.test/v2/pipeline');
    const headers = new Headers(init?.headers);
    // libsql-server 0.24 reads the namespace from x-namespace-bin only, as base64 without padding.
    expect(headers.get('x-namespace-bin')).toBe('dGVuYW50XzE');
    expect(headers.get('x-namespace')).toBeNull();
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(init?.signal).toBe(controller.signal);
    expect(new TextDecoder().decode(init?.body as ArrayBuffer)).toBe('{"requests":[]}');
  });

  it('refuses a request to any other origin before sending it: loopback, another host, http, another port', async () => {
    const sent = vi.fn(ok);
    const send = hranaFetch(sent, BASE, null, () => null);
    for (const url of [
      'http://127.0.0.1:9999/v2/pipeline',
      'https://localhost/v2/pipeline',
      'https://evil.example.test/v2/pipeline',
      'http://db.example.test/v2/pipeline',
      'https://db.example.test:8443/v2/pipeline',
    ]) {
      const error = await send(new Request(url, { method: 'POST', body: '{}' })).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toMatchObject({ code: 'CONNECTION_REFUSED' });
      expect(JSON.stringify(error) + String((error as Error).message)).not.toContain('/v2/pipeline');
    }
    expect(sent).not.toHaveBeenCalled();
  });

  it('sends only Hrana 2 pipeline requests: never a Hrana 3 or protobuf path, and never a GET', async () => {
    const sent = vi.fn(ok);
    const send = hranaFetch(sent, BASE, null, () => null);
    for (const [method, path] of [
      ['GET', 'v3-protobuf'],
      ['POST', 'v3-protobuf/pipeline'],
      ['POST', 'v3/pipeline'],
      ['POST', 'v3-protobuf/cursor'],
      ['GET', 'v2'],
      ['GET', 'v2/pipeline'],
    ] as const) {
      const request = new Request(new URL(path, BASE), method === 'GET' ? {} : { method, body: '{}' });
      await expect(send(request)).rejects.toMatchObject({ code: 'CONNECTION_REFUSED' });
    }
    expect(sent).not.toHaveBeenCalled();
    // A base URL with a path keeps working: the pipeline is named relative to it.
    await hranaFetch(
      sent,
      new URL('https://db.example.test/db/'),
      null,
      () => null,
    )(new Request('https://db.example.test/db/v2/pipeline', { method: 'POST', body: '{}' }));
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('errors an answer larger than the cap', async () => {
    const big = new Uint8Array(1024 * 1024);
    const sent = (): Promise<Response> =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              for (let i = 0; i <= MAX_RESPONSE_BYTES / big.length; i++) controller.enqueue(big);
              controller.close();
            },
          }),
        ),
      );
    const response = await hranaFetch(
      sent,
      BASE,
      null,
      () => null,
    )(new Request('https://db.example.test/v2/pipeline', { method: 'POST', body: '{}' }));
    await expect(response.arrayBuffer()).rejects.toMatchObject({ code: 'QUERY_ERROR' });
  });
});

describe('a server that sends the session elsewhere (base_url, ROB-179)', () => {
  for (const baseUrl of ['http://127.0.0.1:9999/', 'https://evil.example.test/'])
    it(`is refused when it names ${baseUrl}, and nothing is sent there`, async () => {
      fake = createFakeSqld({ token: TOKEN, baseUrl });
      const server = fake;
      const session = await libsqlDescriptor.connect(params(server), signal());
      const error = await session
        .execute('SELECT 1', {
          signal: signal(),
          batchSize: 100,
          onColumns: () => undefined,
          onRows: () => Promise.resolve(),
        })
        .then(
          () => null,
          (e: unknown) => e,
        );
      expect(error).toMatchObject({ code: 'CONNECTION_REFUSED' });
      expect(server.requests.every((r) => r.url.startsWith('http://127.0.0.1:8080/'))).toBe(true);
      await session.close();
    });
});
