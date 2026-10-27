import net from 'node:net';

import type { EgressPurpose } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createEgressGate, memoryLedgerSink, type EgressGate } from '../src';
import { startBrowseProxy, type BrowseProxy, type BrowseProxyOptions } from '../src/browse/proxy';
import { openUpgrade, parseResponse, readExactly, send, startSite, type Site } from './router-support';

// The review window's proxy (review Phase 3 plan §3.1.4, review focus 1 and 2): every connection a review window's
// page makes, judged per window. Chromium answers the proxy's challenge with the window's credentials; a request then
// reaches loopback only at the window's own origins (with Host equal to the authority checked), and any other host only
// over https, by the window's own gate rules, at an address that isn't this machine or the LAN. Real loopback sockets:
// names resolve through a fake lookup, and addresses dial a loopback site in their place.

const PASSWORD = 'A'.repeat(43);
const WINDOW = { id: 'b1', username: 'u1', password: PASSWORD };
const SOURCE = { kind: 'reviewWindow', id: 'b1' } as const;
const BROWSE: Omit<EgressPurpose, 'source'> = { applet: 'review', reason: 'browse' };

const auth = (username = WINDOW.username, password = WINDOW.password) =>
  `Proxy-Authorization: Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;

/** A request through the proxy, `Connection: close`, with the window's credentials unless `credentials` is null. */
function proxied(
  target: string,
  headers: string[] = [],
  credentials: string | null = auth(),
  method = 'GET',
): string {
  return [
    `${method} ${target} HTTP/1.1`,
    'Connection: close',
    ...(credentials === null ? [] : [credentials]),
    ...headers,
    '',
    '',
  ].join('\r\n');
}

let site: Site;
let echo: net.Server;
let echoPort = 0;
let gate: EgressGate;
let sink: ReturnType<typeof memoryLedgerSink>;
let proxy: BrowseProxy;
let blocked: { windowId: string; host: string; port: number }[];
let lookups: Record<string, string[]>;
let dialled: string[];

/** An echo server stands in for every address the proxy dials that isn't loopback. */
async function startEcho(): Promise<void> {
  echo = net.createServer((socket) => socket.pipe(socket));
  await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve));
  echoPort = (echo.address() as net.AddressInfo).port;
}

async function start(options: Partial<BrowseProxyOptions> = {}): Promise<void> {
  proxy = await startBrowseProxy({
    gate,
    lookup: (host) => Promise.resolve(lookups[host] ?? []),
    dial: (address, port) => {
      dialled.push(`${address}:${port}`);
      return net.connect({
        host: '127.0.0.1',
        port: net.isIP(address) && address.startsWith('127.') ? port : echoPort,
      });
    },
    onBlocked: (windowId, target) => blocked.push({ windowId, ...target }),
    ...options,
  });
  proxy.open({ ...WINDOW, loopback: [`127.0.0.1:${site.port}`, `pr-1.shop.localhost:${site.port}`] });
}

beforeEach(async () => {
  site = await startSite();
  await startEcho();
  sink = memoryLedgerSink();
  gate = createEgressGate({ sink, loopback: 'exempt' });
  blocked = [];
  dialled = [];
  lookups = {
    'public.test': ['203.0.113.10'],
    'rebound.test': ['127.0.0.1'],
    'lan.test': ['10.0.0.5'],
    'metadata.test': ['169.254.169.254'],
    'mixed.test': ['203.0.113.11', '192.168.1.4'],
    'v6-loopback.test': ['::1'],
    'v6-ula.test': ['fd12:3456::1'],
    'v6-link.test': ['fe80::1'],
    'cgnat.test': ['100.64.0.1'],
    'mapped.test': ['::ffff:127.0.0.1'],
    'unspecified.test': ['0.0.0.0'],
    'metadata.google.internal': ['169.254.169.254'],
    'nat64.test': ['64:ff9b::a9fe:a9fe'],
    'compatible.test': ['::169.254.169.254'],
    'translated.test': ['::ffff:0:a9fe:a9fe'],
  };
  gate.allowFor(
    SOURCE,
    Object.keys(lookups).map((host) => ({ host, port: 443, protocol: 'https' as const })),
    BROWSE,
  );
  await start();
});

afterEach(async () => {
  await proxy.stop();
  await site.close();
  await new Promise<void>((resolve) => echo.close(() => resolve()));
});

/** Opens a CONNECT tunnel; resolves with its answer and the socket. */
const connect = (authority: string, credentials: string | null = auth()) =>
  openUpgrade(
    proxy.port,
    [
      `CONNECT ${authority} HTTP/1.1`,
      `Host: ${authority}`,
      ...(credentials === null ? [] : [credentials]),
      '',
      '',
    ].join('\r\n'),
  );

describe('credentials', () => {
  it('challenges a request without them, or with a wrong user name or password, and reaches nothing', async () => {
    for (const credentials of [
      null,
      auth('u1', 'B'.repeat(43)),
      auth('u2', PASSWORD),
      'Proxy-Authorization: Bearer x',
    ]) {
      const answer = parseResponse(
        await send(proxy.port, proxied(`http://127.0.0.1:${site.port}/`, [], credentials)),
      );
      expect(answer.status, String(credentials)).toBe(407);
      expect(answer.headers.get('proxy-authenticate')?.[0]).toMatch(/^Basic realm=/);
    }
    expect((await connect('public.test:443', null)).response.status).toBe(407);
    expect(site.seen).toEqual([]);
    expect(dialled).toEqual([]);
  });

  it('stops answering for a window once it closes', async () => {
    proxy.close(WINDOW.id);
    const answer = parseResponse(await send(proxy.port, proxied(`http://127.0.0.1:${site.port}/`)));
    expect(answer.status).toBe(407);
    expect(site.seen).toEqual([]);
  });
});

describe('the request target', () => {
  it('forwards an absolute-form request to the window’s loopback origin, with Host the authority it checked', async () => {
    const answer = parseResponse(
      await send(
        proxy.port,
        proxied(`http://pr-1.shop.localhost:${site.port}/orders?page=2`, [
          'Host: other.shop.localhost',
          'Proxy-Connection: keep-alive',
        ]),
      ),
    );
    expect(answer.status).toBe(200);
    expect(answer.body).toBe('ok /orders?page=2');
    const [seen] = site.seen;
    expect(seen?.url).toBe('/orders?page=2');
    expect(seen?.headers.host).toBe(`pr-1.shop.localhost:${site.port}`);
    expect(seen?.headers['proxy-authorization']).toBeUndefined();
    expect(seen?.headers['proxy-connection']).toBeUndefined();
  });

  it('tunnels CONNECT to a loopback origin of the window', async () => {
    const { socket, response } = await connect(`127.0.0.1:${site.port}`);
    expect(response.status).toBe(200);
    socket.write(`GET /tunnel HTTP/1.1\r\nHost: 127.0.0.1:${site.port}\r\nConnection: close\r\n\r\n`);
    expect(await readExactly(socket, 'HTTP/1.1 200')).toContain('ok /tunnel');
    socket.destroy();
  });

  it('refuses anything it can’t parse strictly with 400, and reaches nothing', async () => {
    for (const target of [
      '/orders',
      '*',
      `ftp://127.0.0.1:${site.port}/`,
      `http://user:pw@127.0.0.1:${site.port}/`,
      'http://127.0.0.1:0/',
      'http://127.0.0.1:65536/',
      'http://bad_host:80/',
      'http://2130706433/',
    ]) {
      const answer = parseResponse(await send(proxy.port, proxied(target)));
      expect(answer.status, target).toBe(400);
    }
    for (const authority of [
      'public.test',
      'public.test:0',
      'public.test:99999',
      'a b:443',
      '[::1:443',
      'x:443/y',
    ]) {
      const { response, socket } = await connect(authority);
      expect(response.status, authority).toBe(400);
      socket.destroy();
    }
    expect(site.seen).toEqual([]);
    expect(dialled).toEqual([]);
  });
});

describe('loopback', () => {
  it('reaches only the window’s own loopback origins: no database, Mailpit or other branch site', async () => {
    for (const target of [
      'http://127.0.0.1:3306/',
      'http://127.0.0.1:8025/api/v1/messages',
      `http://other.shop.localhost:${site.port}/`,
      `http://localhost:${site.port}/`,
      `http://127.0.0.2:${site.port}/`,
      `http://[::1]:${site.port}/`,
    ]) {
      const answer = parseResponse(await send(proxy.port, proxied(target)));
      expect(answer.status, target).toBe(403);
    }
    const { response, socket } = await connect('127.0.0.1:5432');
    expect(response.status).toBe(403);
    socket.destroy();
    expect(site.seen).toEqual([]);
    expect(blocked).toContainEqual({ windowId: 'b1', host: '127.0.0.1', port: 3306 });
    expect(blocked).toContainEqual({ windowId: 'b1', host: 'other.shop.localhost', port: site.port });
  });

  it('follows the window’s list as the tester changes it', async () => {
    proxy.update(WINDOW.id, [`localhost:${site.port}`]);
    expect(parseResponse(await send(proxy.port, proxied(`http://localhost:${site.port}/`))).status).toBe(200);
    expect(parseResponse(await send(proxy.port, proxied(`http://127.0.0.1:${site.port}/`))).status).toBe(403);
  });

  it('never reaches an origin it was told to refuse, by any loopback name or address, even when listed', async () => {
    await proxy.stop();
    // The dev server's origin: every loopback name and address at its port reaches the same server.
    await start({ refusedOrigins: [`localhost:${site.port}`] });
    for (const host of ['127.0.0.1', 'pr-1.shop.localhost']) {
      const response = parseResponse(await send(proxy.port, proxied(`http://${host}:${site.port}/`)));
      expect(response.status, host).toBe(403);
    }
    const tunnel = await connect(`127.0.0.1:${site.port}`);
    expect(tunnel.response.status).toBe(403);
    tunnel.socket.destroy();
    expect(site.seen).toEqual([]);
  });
});

describe('other hosts', () => {
  it('tunnels https to a name the window’s rules allow, at the address it checked, and lists the use', async () => {
    const { socket, response } = await connect('public.test:443');
    expect(response.status).toBe(200);
    socket.write('hello');
    expect(await readExactly(socket, 'hello')).toBe('hello');
    socket.destroy();
    expect(dialled).toEqual(['203.0.113.10:443']);
    expect(sink.rows()).toContainEqual(
      expect.objectContaining({ host: 'public.test', port: 443, protocol: 'https', source: SOURCE }),
    );
  });

  it('refuses a name that resolves to this machine, the LAN, link-local or a reserved address (DNS rebinding)', async () => {
    for (const host of [
      'rebound.test',
      'lan.test',
      'metadata.test',
      'mixed.test',
      'v6-loopback.test',
      'v6-ula.test',
      'v6-link.test',
      'cgnat.test',
      'mapped.test',
      'unspecified.test',
      'metadata.google.internal',
      'nat64.test',
      'compatible.test',
      'translated.test',
      'unresolvable.test',
    ]) {
      const { response, socket } = await connect(`${host}:443`);
      expect(response.status, host).toBe(403);
      socket.destroy();
    }
    expect(dialled).toEqual([]);
  });

  it('refuses a host only another owner’s rule allows: an account’s host stays closed to the page', async () => {
    gate.allowFor(
      { kind: 'account', id: 'acc-1' },
      [{ host: 'api.github.com', port: 443, protocol: 'https' }],
      {
        applet: 'review',
        reason: 'codeHost',
      },
    );
    lookups['api.github.com'] = ['203.0.113.20'];
    const { response, socket } = await connect('api.github.com:443');
    expect(response.status).toBe(403);
    socket.destroy();
    expect(blocked).toContainEqual({ windowId: 'b1', host: 'api.github.com', port: 443 });
    expect(sink.rows()).toContainEqual(
      expect.objectContaining({ host: 'api.github.com', blocked: 1, source: SOURCE }),
    );
  });

  it('refuses plain http off this machine, even to an allowed name', async () => {
    gate.allowFor(SOURCE, [{ host: 'public.test', port: 80, protocol: 'https' }], BROWSE);
    expect(parseResponse(await send(proxy.port, proxied('http://public.test/'))).status).toBe(403);
    expect(dialled).toEqual([]);
  });

  it('reaches a LAN address by its literal, but never a link-local, metadata or unspecified one', async () => {
    const never = [
      '169.254.169.254',
      '0.0.0.0',
      '[::]',
      '[fe80::1]',
      '[::ffff:169.254.169.254]',
      '[::ffff:a9fe:a9fe]',
      '[::169.254.169.254]',
      '[::ffff:0:169.254.169.254]',
      '[64:ff9b::169.254.169.254]',
    ];
    gate.allowFor(
      SOURCE,
      ['192.168.1.20', ...never].map((host) => ({ host, port: 443, protocol: 'https' as const })),
      BROWSE,
    );
    const lan = await connect('192.168.1.20:443');
    expect(lan.response.status).toBe(200);
    lan.socket.destroy();
    for (const host of never) {
      const refused = await connect(`${host}:443`);
      expect(refused.response.status, host).toBe(403);
      refused.socket.destroy();
    }
    expect(dialled).toEqual(['192.168.1.20:443']);
  });
});

describe('limits', () => {
  it('refuses a window’s connections past its cap with 503', async () => {
    await proxy.stop();
    await start({ maxSockets: 2 });
    const first = await connect('public.test:443');
    const second = await connect('public.test:443');
    const third = await connect('public.test:443');
    expect([first, second, third].map((t) => t.response.status)).toEqual([200, 200, 503]);
    for (const tunnel of [first, second, third]) tunnel.socket.destroy();
  });

  it('closes an idle tunnel, and every tunnel of a window that closes', async () => {
    await proxy.stop();
    await start({ idleMs: 100 });
    const idle = await connect('public.test:443');
    await new Promise((resolve) => idle.socket.once('close', resolve));
    const open = await connect('public.test:443');
    const closed = new Promise((resolve) => open.socket.once('close', resolve));
    proxy.close(WINDOW.id);
    await closed;
  });

  it('logs nothing about a request', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    await send(proxy.port, proxied(`http://127.0.0.1:${site.port}/secret?token=abc`));
    await send(proxy.port, proxied('http://127.0.0.1:3306/?token=abc'));
    (await connect('rebound.test:443')).socket.destroy();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    for (const spy of spies) spy.mockRestore();
  });
});
