import https from 'node:https';
import type net from 'node:net';
import tls from 'node:tls';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  listenLoopbackHttp,
  listenLoopbackHttps,
  secureContexts,
  startLoopbackRouter,
  type LoopbackListener,
  type LoopbackRouter,
  type RouterRoute,
} from '../src';
import { verifyChain } from '../src/testing';
import {
  PAGES,
  parseResponse,
  request,
  send,
  startSite,
  type RawResponse,
  type Site,
} from './router-support';
import { hasOpenssl, makeTestCa, type Leaf, type TestCa } from './tls-certs';

// HTTPS on the router (sites Phase 3 plan §3.2.3, Q1): the same proxy as plain HTTP, terminating TLS with leaves the
// core issues. SNI picks the leaf, and a name with none fails the handshake (there is no default certificate); Host
// must name the same site as SNI; every Phase 2 rule (Host routing, origin-form only, no CONNECT, the client's
// forwarding headers dropped) holds. Real loopback sockets, each probe within 2 s.

const PROBE_MS = 2_000;

describe.skipIf(!hasOpenssl())('the router over TLS', () => {
  let ca: TestCa;
  let shop: Leaf;
  let blog: Leaf;
  let other: TestCa;
  let site: Site;
  let listener: LoopbackListener;
  const routes = new Map<string, RouterRoute>();

  beforeAll(async () => {
    ca = makeTestCa();
    other = makeTestCa();
    shop = ca.leaf(['shop.test', '*.shop.test', 'shop.localhost']);
    blog = ca.leaf(['blog.test']);
    site = await startSite();
    for (const host of ['shop.test', 'feature-x.shop.test', 'shop.localhost', 'blog.test'])
      routes.set(host, { host, port: site.port, link: null });
    const contexts = secureContexts([
      shop,
      blog,
      { names: ['broken.test'], cert: 'not a cert', key: 'nope' },
    ]);
    listener = await listenLoopbackHttps(
      0,
      (host) => routes.get(host),
      PAGES,
      (name) => contexts.get(name),
    );
  });
  afterAll(async () => {
    await listener.close();
    await site.close();
    ca.cleanup();
    other.cleanup();
  });
  afterEach(() => {
    site.seen.length = 0;
  });

  /** An HTTPS request trusting the test CA; rejects on a TLS failure. */
  function get(options: {
    servername: string;
    host: string;
    path?: string;
    headers?: Record<string, string>;
    maxVersion?: tls.SecureVersion;
  }): Promise<RawResponse> {
    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          host: '127.0.0.1',
          port: listener.port,
          servername: options.servername,
          ca: [ca.cert],
          path: options.path ?? '/',
          headers: { Host: options.host, ...options.headers },
          agent: false,
          timeout: PROBE_MS,
          ...(options.maxVersion === undefined ? {} : { maxVersion: options.maxVersion }),
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: new Map(Object.entries(res.headersDistinct).map(([k, v]) => [k, v ?? []])),
              body: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        },
      );
      req.on('timeout', () => req.destroy(new Error('timed out')));
      req.on('error', reject);
      req.end();
    });
  }

  /** Writes `raw` over TLS as is, and reads until the server closes. */
  function sendTls(servername: string, raw: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = tls.connect({ host: '127.0.0.1', port: listener.port, servername, ca: [ca.cert] }, () =>
        socket.write(raw),
      );
      const timer = setTimeout(() => socket.destroy(new Error('timed out')), PROBE_MS);
      const chunks: Buffer[] = [];
      socket.on('data', (chunk: Buffer) => chunks.push(chunk));
      socket.on('close', () => {
        clearTimeout(timer);
        resolve(Buffer.concat(chunks).toString('latin1'));
      });
      socket.on('error', reject);
    });
  }

  const host = (name: string) => `${name}:${listener.port}`;

  it('forwards a request whose SNI and Host name a site, saying it came over https', async () => {
    const response = await get({ servername: 'shop.test', host: host('shop.test'), path: '/a' });
    expect(response).toMatchObject({ status: 200, body: 'ok /a' });
    expect(site.seen[0]?.headers).toMatchObject({
      host: host('shop.test'),
      'x-forwarded-proto': 'https',
      'x-forwarded-port': String(listener.port),
      'x-forwarded-host': host('shop.test'),
    });
  });

  it('serves a branch name with the site’s wildcard leaf, and the .localhost name with its own', async () => {
    expect((await get({ servername: 'feature-x.shop.test', host: host('feature-x.shop.test') })).status).toBe(
      200,
    );
    expect((await get({ servername: 'shop.localhost', host: host('shop.localhost') })).status).toBe(200);
  });

  it('fails the handshake for a name with no leaf, a leaf that didn’t parse, and no SNI at all', async () => {
    await expect(get({ servername: 'other.test', host: host('other.test') })).rejects.toThrow();
    await expect(get({ servername: 'broken.test', host: host('broken.test') })).rejects.toThrow();
    await expect(get({ servername: '', host: host('shop.test') })).rejects.toThrow();
    // One label only: a wildcard never covers deeper names.
    await expect(get({ servername: 'a.b.shop.test', host: host('a.b.shop.test') })).rejects.toThrow();
    expect(site.seen).toEqual([]);
  });

  it('answers 421 when Host names another site than SNI, and reaches neither', async () => {
    const response = await get({ servername: 'shop.test', host: host('blog.test') });
    expect(response.status).toBe(421);
    expect(site.seen).toEqual([]);
  });

  it('wants Host on the HTTPS port', async () => {
    const response = await get({ servername: 'shop.test', host: 'shop.test:1' });
    expect(response.status).toBe(404);
    expect(site.seen).toEqual([]);
  });

  it('refuses TLS older than 1.2', async () => {
    await expect(
      get({ servername: 'shop.test', host: host('shop.test'), maxVersion: 'TLSv1.1' }),
    ).rejects.toThrow();
  });

  it('refuses a TLS 1.2 renegotiation', async () => {
    const outcome = await new Promise<string>((resolve) => {
      const socket = tls.connect({
        host: '127.0.0.1',
        port: listener.port,
        servername: 'shop.test',
        ca: [ca.cert],
        maxVersion: 'TLSv1.2',
      });
      const timer = setTimeout(() => done('no answer'), PROBE_MS);
      const done = (result: string) => {
        clearTimeout(timer);
        socket.destroy();
        resolve(result);
      };
      socket.once('secureConnect', () => {
        socket.renegotiate({}, (error) => done(error ? 'refused' : 'renegotiated'));
      });
      socket.once('close', () => done('refused'));
      socket.on('error', () => done('refused'));
    });

    expect(outcome).toBe('refused');
  });

  it('drops the client’s forwarding headers in every spelling', async () => {
    await get({
      servername: 'shop.test',
      host: host('shop.test'),
      headers: { 'X-Forwarded-Proto': 'http', 'X-Forwarded_Proto': 'http', Forwarded: 'proto=http' },
    });
    const headers = site.seen[0]?.headers ?? {};
    expect(headers['x-forwarded-proto']).toBe('https');
    expect(headers['forwarded']).toBeUndefined();
    expect(Object.keys(headers).some((name) => name.includes('_'))).toBe(false);
  });

  it('refuses an absolute-form target and CONNECT, over TLS too', async () => {
    const absolute = await sendTls('shop.test', request('http://example.com/', host('shop.test')));
    expect(parseResponse(absolute).status).toBe(400);
    const connect = await sendTls(
      'shop.test',
      `CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n`,
    );
    expect(parseResponse(connect).status).toBe(405);
    expect(site.seen).toEqual([]);
  });

  it('upgrades a WebSocket over TLS to the site', async () => {
    const echo = await startSite();
    echo.server.on('upgrade', (_req, socket: net.Socket) => {
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
      socket.on('data', (chunk) => socket.write(chunk));
    });
    routes.set('ws.shop.test', { host: 'ws.shop.test', port: echo.port, link: null });
    const reply = await new Promise<string>((resolve, reject) => {
      const socket = tls.connect({
        host: '127.0.0.1',
        port: listener.port,
        servername: 'ws.shop.test',
        ca: [ca.cert],
      });
      const timer = setTimeout(() => socket.destroy(new Error('timed out')), PROBE_MS);
      let received = '';
      socket.on('secureConnect', () =>
        socket.write(
          `GET /ws HTTP/1.1\r\nHost: ${host('ws.shop.test')}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`,
        ),
      );
      socket.on('data', (chunk: Buffer) => {
        received += chunk.toString('latin1');
        if (received.includes('\r\n\r\n') && !received.includes('ping')) socket.write('ping');
        if (received.endsWith('ping')) {
          clearTimeout(timer);
          socket.destroy();
          resolve(received);
        }
      });
      socket.on('error', reject);
    });
    expect(reply.startsWith('HTTP/1.1 101')).toBe(true);
    routes.delete('ws.shop.test');
    await echo.close();
  });

  it('checks a chain against a CA for a name, for the core’s CA tests', async () => {
    const chain = { chain: [shop.cert], key: shop.key };
    expect(await verifyChain({ ca: ca.cert, servername: 'shop.test', ...chain })).toBe(true);
    expect(await verifyChain({ ca: ca.cert, servername: 'evil.test', ...chain })).toBe(false);
    expect(await verifyChain({ ca: other.cert, servername: 'shop.test', ...chain })).toBe(false);
  });

  describe('through the worker', () => {
    let router: LoopbackRouter | null = null;
    afterEach(async () => {
      await router?.close();
      router = null;
    });

    it('serves HTTPS beside HTTP once it has routes and leaves', async () => {
      router = await startLoopbackRouter({ port: 0, httpsPort: 0, pages: PAGES });
      expect(router.httpsPort).toEqual(expect.any(Number));
      router.setRoutes([{ host: 'shop.test', port: site.port, link: null }]);
      router.setCerts([shop]);
      const httpsPort = router.httpsPort as number;
      await vi.waitFor(
        async () => {
          const response = await new Promise<number>((resolve, reject) => {
            const req = https.request(
              {
                host: '127.0.0.1',
                port: httpsPort,
                servername: 'shop.test',
                ca: [ca.cert],
                headers: { Host: `shop.test:${httpsPort}` },
                agent: false,
                timeout: PROBE_MS,
              },
              (res) => {
                res.resume();
                resolve(res.statusCode ?? 0);
              },
            );
            req.on('error', reject);
            req.end();
          });
          expect(response).toBe(200);
        },
        { timeout: 5_000 },
      );
    });

    it('keeps serving HTTP when the HTTPS port is taken, and says why', async () => {
      const taken = await listenLoopbackHttp(0, () => undefined, PAGES);
      router = await startLoopbackRouter({ port: 0, httpsPort: taken.port, pages: PAGES });
      expect(router.httpsPort).toBeNull();
      expect(router.httpsError).toBe('EADDRINUSE');
      expect(parseResponse(await send(router.port, request('/', `x.localhost:${router.port}`))).status).toBe(
        404,
      );
      await taken.close();
    });
  });
});

describe('.test names on the plain HTTP router', () => {
  it('routes a .test Host as it routes a .localhost one', async () => {
    const site = await startSite();
    const listener = await listenLoopbackHttp(
      0,
      (host) => (host === 'shop.test' ? { host, port: site.port, link: null } : undefined),
      PAGES,
    );
    try {
      expect(parseResponse(await send(listener.port, request('/t', `shop.test:${listener.port}`))).body).toBe(
        'ok /t',
      );
      expect(
        parseResponse(await send(listener.port, request('/', `shop.example:${listener.port}`))).status,
      ).toBe(404);
    } finally {
      await listener.close();
      await site.close();
    }
  });
});
