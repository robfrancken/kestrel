import type http from 'node:http';
import net from 'node:net';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { listenLoopback, listenLoopbackHttp, type LoopbackListener, type RouterRoute } from '../src';
import {
  PAGES,
  freePort,
  hasIpv6Loopback,
  once,
  openUpgrade,
  parseResponse,
  readExactly,
  request,
  send,
  startSite,
  type Site,
} from './router-support';

// The `*.localhost` router (sites design §7.2, plan §3.2), in the test's own thread, over real loopback sockets. A
// page in the browser can send it anything, so every refusal is proven on the wire, and so is that nothing reaches a
// port other than a running site's.

let routes: Map<string, RouterRoute>;
let router: LoopbackListener;
let site: Site;
const cleanups: (() => Promise<void> | void)[] = [];

beforeEach(async () => {
  routes = new Map();
  router = await listenLoopbackHttp(0, (host) => routes.get(host), PAGES);
  site = await startSite();
  routes.set('shop.localhost', { host: 'shop.localhost', port: site.port, link: null });
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0)) await cleanup();
  await router.close();
  await site.close();
});

const shop = () => `shop.localhost:${router.port}`;

/** Lets pending I/O callbacks run without touching (possibly fake) timers. */
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('listenLoopbackHttp: forwarding', () => {
  it('proxies an origin-form request to the site, keeping Host and setting its own X-Forwarded-* headers', async () => {
    const response = parseResponse(
      await send(
        router.port,
        request('/x?y=1', shop(), [
          'Forwarded: for=203.0.113.9;proto=https',
          'X-Forwarded-For: 203.0.113.9',
          'X-Forwarded-Host: evil.example',
          'X-Forwarded-Proto: https',
          'X-Forwarded-Port: 443',
          'X-Forwarded-Prefix: /admin',
          'Cookie: session=abc',
        ]),
      ),
    );

    expect(response.status).toBe(200);
    expect(response.body).toBe('ok /x?y=1');
    expect(site.seen).toHaveLength(1);
    const [seen] = site.seen;
    expect(seen).toMatchObject({ method: 'GET', url: '/x?y=1' });
    expect(seen?.headers).toMatchObject({
      host: shop(),
      cookie: 'session=abc',
      'x-forwarded-for': '127.0.0.1',
      'x-forwarded-proto': 'http',
      'x-forwarded-host': shop(),
      'x-forwarded-port': String(router.port),
    });
    expect(seen?.headers['forwarded']).toBeUndefined();
    expect(seen?.headers['x-forwarded-prefix']).toBeUndefined();
    // Exactly one of each: the client's copies are gone, not merged with the router's.
    const names = (seen?.rawHeaders ?? [])
      .filter((_, index) => index % 2 === 0)
      .map((name) => name.toLowerCase());
    for (const name of ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port'])
      expect(
        names.filter((each) => each === name),
        name,
      ).toHaveLength(1);
  });

  it('drops hop-by-hop request headers, and those the Connection header names, but never Host or Content-Length', async () => {
    const response = parseResponse(
      await send(
        router.port,
        [
          'POST /form HTTP/1.1',
          `Host: ${shop()}`,
          'Connection: close, X-Hop, Host, Content-Length',
          'X-Hop: 1',
          'Keep-Alive: timeout=5',
          'Proxy-Authorization: Basic eDp5',
          'Proxy-Connection: keep-alive',
          'TE: trailers',
          'Trailer: X-Checksum',
          'Upgrade: websocket',
          'Content-Length: 5',
          '',
          'hello',
        ].join('\r\n'),
      ),
    );

    expect(response.status).toBe(200);
    const headers = site.seen[0]?.headers ?? {};
    expect(headers).toMatchObject({ host: shop(), 'content-length': '5' });
    for (const name of [
      'x-hop',
      'keep-alive',
      'proxy-authorization',
      'proxy-connection',
      'te',
      'trailer',
      'upgrade',
    ])
      expect(headers[name], name).toBeUndefined();
  });

  it('routes the Host case-insensitively and without its trailing dot', async () => {
    const response = parseResponse(await send(router.port, request('/', `SHOP.LocalHost.:${router.port}`)));
    expect(response.status).toBe(200);
  });

  it("passes the site's status and headers back, without its hop-by-hop headers", async () => {
    await site.close();
    site = await startSite((_req, res) => {
      res.writeHead(201, {
        'Set-Cookie': 'a=1',
        'X-App': 'yes',
        Connection: 'close, X-Hop',
        'X-Hop': '1',
        'Keep-Alive': 'timeout=9',
        'Content-Length': '7',
      });
      res.end('created');
    });
    routes.set('shop.localhost', { host: 'shop.localhost', port: site.port, link: null });

    const response = parseResponse(await send(router.port, request('/', shop())));

    expect(response.status).toBe(201);
    expect(response.body).toBe('created');
    expect(response.headers.get('set-cookie')).toEqual(['a=1']);
    expect(response.headers.get('x-app')).toEqual(['yes']);
    expect(response.headers.get('x-hop')).toBeUndefined();
    expect(response.headers.get('keep-alive')).toBeUndefined();
  });

  it('streams a 50 MB upload with backpressure: with the site not reading, the client cannot get 32 MB in', async () => {
    const total = 50 * 1024 * 1024;
    let paused: http.IncomingMessage | null = null;
    await site.close();
    site = await startSite((req, res) => {
      req.pause();
      paused = req;
      let received = 0;
      req.on('data', (chunk: Buffer) => (received += chunk.length));
      req.on('end', () =>
        res.writeHead(200, { 'Content-Length': String(received).length }).end(String(received)),
      );
    });
    routes.set('shop.localhost', { host: 'shop.localhost', port: site.port, link: null });

    const socket = net.connect({ host: '127.0.0.1', port: router.port });
    await once(socket, 'connect');
    const answer = new Promise<string>((resolve) => {
      const chunks: Buffer[] = [];
      socket.on('data', (chunk: Buffer) => chunks.push(chunk));
      socket.on('close', () => resolve(Buffer.concat(chunks).toString('latin1')));
    });
    socket.write(request('/upload', shop(), [`Content-Length: ${total}`], 'POST'));
    const chunk = Buffer.alloc(64 * 1024, 0x61);
    let written = 0;
    const drained = (quiet: number | null) =>
      new Promise<boolean>((resolve) => {
        const timer = quiet === null ? undefined : setTimeout(() => resolve(false), quiet);
        socket.once('drain', () => {
          clearTimeout(timer);
          resolve(true);
        });
      });

    // Write until the router stops taking bytes for half a second.
    while (written < total) {
      written += chunk.length;
      if (!socket.write(chunk) && !(await drained(500))) break;
    }
    expect(written).toBeLessThan(32 * 1024 * 1024);

    await vi.waitFor(() => expect(paused).not.toBeNull());
    (paused as http.IncomingMessage | null)?.resume();
    while (written < total) {
      written += chunk.length;
      if (!socket.write(chunk)) await drained(null);
    }

    const response = parseResponse(await answer);
    expect(response.status).toBe(200);
    expect(response.body).toBe(String(total));
  }, 30_000);
});

describe('listenLoopbackHttp: refusals', () => {
  it.each([
    ['an unknown site', (port: number) => `nope.localhost:${port}`],
    ['a foreign name (DNS rebinding)', (port: number) => `evil.example:${port}`],
    ['a name that only starts like a site', (port: number) => `shop.localhost.evil.example:${port}`],
    ['the wrong port', (port: number) => `shop.localhost:${port === 65_535 ? 1 : port + 1}`],
    ['no port while the router is not on 80', () => 'shop.localhost'],
    ['an IPv4 address', (port: number) => `127.0.0.1:${port}`],
    ['an IPv6 address', (port: number) => `[::1]:${port}`],
  ])('answers %s with the unknown page, and forwards nothing', async (_what, host) => {
    const response = parseResponse(await send(router.port, request('/', host(router.port))));
    expect(response.status).toBe(404);
    expect(response.body).toContain('No site &lt;here&gt;');
    expect(response.body).not.toContain(host(router.port));
    expect(site.seen).toEqual([]);
  });

  it('refuses a request without exactly one Host', async () => {
    const noHost = parseResponse(await send(router.port, 'GET / HTTP/1.0\r\n\r\n'));
    const twoHosts = parseResponse(
      await send(router.port, request('/', shop(), [`Host: nope.localhost:${router.port}`])),
    );
    expect(noHost.status).toBe(400);
    expect(twoHosts.status).toBe(400);
    expect(site.seen).toEqual([]);
  });

  it('refuses absolute-form and asterisk-form targets and CONNECT, and nothing reaches another listener', async () => {
    let reached = 0;
    const bystander = await listenLoopback((socket) => {
      reached += 1;
      socket.destroy();
    });
    cleanups.push(() => bystander.close());
    const elsewhere = `127.0.0.1:${bystander.port}`;

    const absolute = parseResponse(await send(router.port, request(`http://${elsewhere}/`, shop())));
    const ownAbsolute = parseResponse(await send(router.port, request(`http://${shop()}/`, shop())));
    const asterisk = parseResponse(await send(router.port, request('*', shop(), [], 'OPTIONS')));
    // The router closes the connection after its answer, so send() returns at all.
    const connect = parseResponse(
      await send(router.port, `CONNECT ${elsewhere} HTTP/1.1\r\nHost: ${elsewhere}\r\n\r\n`),
    );

    expect([absolute.status, ownAbsolute.status, asterisk.status]).toEqual([400, 400, 400]);
    expect(connect.status).toBe(405);
    expect(reached).toBe(0);
    expect(site.seen).toEqual([]);
  });

  it("shows a stopped site's page with its link, as a static page that never echoes the Host", async () => {
    routes.set('shop.localhost', {
      host: 'shop.localhost',
      port: null,
      link: 'acme-tools://sites/open?siteId=s1&from="router"',
    });

    const response = parseResponse(await send(router.port, request('/', shop())));

    expect(response.status).toBe(503);
    expect(response.headers.get('content-type')).toEqual(['text/html; charset=utf-8']);
    expect(response.headers.get('content-security-policy')).toEqual([
      "default-src 'none'; style-src 'unsafe-inline'",
    ]);
    expect(response.headers.get('x-content-type-options')).toEqual(['nosniff']);
    expect(response.headers.get('cache-control')).toEqual(['no-store']);
    expect(response.body).toContain('The site is stopped');
    expect(response.body).toContain(
      '<a href="acme-tools://sites/open?siteId=s1&amp;from=&quot;router&quot;">Open the site</a>',
    );
    expect(response.body).not.toContain('shop.localhost');
    expect(site.seen).toEqual([]);
  });

  it('gives the unreachable page with 502 when the site refuses the connection', async () => {
    const closed = await freePort();
    routes.set('shop.localhost', {
      host: 'shop.localhost',
      port: closed,
      link: 'acme-tools://sites/open?siteId=s1',
    });

    const response = parseResponse(await send(router.port, request('/', shop())));

    expect(response.status).toBe(502);
    expect(response.body).toContain('The site is not answering');
    expect(response.body).toContain('acme-tools://sites/open?siteId=s1');
  });

  it('gives the unreachable page with 504 when the site does not accept within 5 s', async () => {
    const blackHole = 9;
    const connect = net.connect.bind(net) as (...args: unknown[]) => net.Socket;
    const spy = vi
      .spyOn(net, 'connect')
      .mockImplementation((...args: unknown[]) =>
        (args[0] as { port?: unknown }).port === blackHole ? new net.Socket() : connect(...args),
      );
    routes.set('shop.localhost', { host: 'shop.localhost', port: blackHole, link: null });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    let settled = false;
    const answer = send(router.port, request('/', shop())).finally(() => (settled = true));
    while (!spy.mock.calls.some(([options]) => (options as { port?: unknown }).port === blackHole))
      await turn();
    vi.advanceTimersByTime(4_900);
    for (let i = 0; i < 20; i += 1) await turn();
    expect(settled).toBe(false);
    vi.advanceTimersByTime(100);

    const response = parseResponse(await answer);
    expect(response.status).toBe(504);
    expect(response.body).toContain('The site is not answering');
  });

  it('answers headers over 16 KiB with 431 and a URL over 8 KiB with 414', async () => {
    const bigHeaders = parseResponse(
      await send(router.port, request('/', shop(), [`X-Big: ${'a'.repeat(17 * 1024)}`])),
    );
    const longUrl = parseResponse(await send(router.port, request(`/${'a'.repeat(8 * 1024 + 1)}`, shop())));
    expect(bigHeaders.status).toBe(431);
    expect(longUrl.status).toBe(414);
    expect(site.seen).toEqual([]);
  });
});

describe('listenLoopbackHttp: WebSocket', () => {
  const upgradeHead = (host: string, protocol = 'websocket') =>
    [
      'GET /hmr HTTP/1.1',
      `Host: ${host}`,
      'Connection: Upgrade',
      `Upgrade: ${protocol}`,
      'Sec-WebSocket-Version: 13',
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      'X-Forwarded-For: 203.0.113.9',
      '',
      '',
    ].join('\r\n');

  /** Makes the site answer upgrades with 101 and echo every byte back as `echo:<bytes>`. */
  function echoUpgrades(): { heads: http.IncomingMessage[] } {
    const heads: http.IncomingMessage[] = [];
    site.server.on('upgrade', (req: http.IncomingMessage, socket: net.Socket) => {
      heads.push(req);
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
      socket.on('data', (chunk: Buffer) => socket.write(`echo:${chunk.toString('latin1')}`));
      socket.on('error', () => undefined);
    });
    return { heads };
  }

  it('proxies a WebSocket upgrade and pipes bytes both ways', async () => {
    const { heads } = echoUpgrades();

    const { socket, response, rest } = await openUpgrade(router.port, upgradeHead(shop()));
    cleanups.push(() => void socket.destroy());

    expect(response.status).toBe(101);
    socket.write('ping');
    expect(await readExactly(socket, 'echo:ping', rest)).toBe('echo:ping');
    expect(heads[0]?.url).toBe('/hmr');
    expect(heads[0]?.headers).toMatchObject({
      host: shop(),
      upgrade: 'websocket',
      connection: 'Upgrade',
      'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      'x-forwarded-for': '127.0.0.1',
    });
  });

  it('refuses other upgrades with 400, and an upgrade for an unknown site with 404', async () => {
    const { heads } = echoUpgrades();
    const h2c = parseResponse(await send(router.port, upgradeHead(shop(), 'h2c')));
    const unknown = parseResponse(await send(router.port, upgradeHead(`nope.localhost:${router.port}`)));
    expect(h2c.status).toBe(400);
    expect(unknown.status).toBe(404);
    expect(heads).toEqual([]);
  });

  it('close frees the port and ends open connections, a WebSocket included', async () => {
    echoUpgrades();
    const { socket, response } = await openUpgrade(router.port, upgradeHead(shop()));
    expect(response.status).toBe(101);
    const ended = once(socket, 'close');

    await router.close();
    await ended;
    const again = await listenLoopback(() => undefined, router.port);
    await again.close();
  });
});

describe('listenLoopbackHttp: listening', () => {
  it('binds [::1] on the same port when the system has IPv6 loopback', async (context) => {
    if (!(await hasIpv6Loopback())) return context.skip();
    const response = parseResponse(await send(router.port, request('/', shop()), '::1'));
    expect(response.status).toBe(200);
  });

  it('never binds an address other than loopback', () => {
    expect(router.address()).toEqual({ address: '127.0.0.1', port: router.port });
  });

  it('rejects with EADDRINUSE when the port is taken', async () => {
    const taken = await listenLoopback(() => undefined);
    cleanups.push(() => taken.close());
    await expect(listenLoopbackHttp(taken.port, () => undefined, PAGES)).rejects.toMatchObject({
      code: 'EADDRINUSE',
    });
  });
});
