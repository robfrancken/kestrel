import type http from 'node:http';
import type net from 'node:net';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  startLoopbackRouter,
  type LoopbackListener,
  type LoopbackRouter,
  type RouterPages,
  type ShareEvent,
  type ShareRoute,
} from '../src';
import { listenShare } from '../src/share/listener';
import {
  freePort,
  openUpgrade,
  PAGES,
  parseResponse,
  readExactly,
  request,
  send,
  startSite,
  type RawResponse,
  type Site,
} from './router-support';

// A share's listener (sites Phase 3 plan §3.4, Review focus 5): one site's port, reached through the router's proxy
// core, behind the share key. A visitor without the key, with a wrong one, `Host: evil.example`, an absolute-form
// target, CONNECT or spoofed forwarding headers gets a refusal, and no byte reaches the site; the key never reaches it
// either; the listener binds only 127.0.0.1 or a private address and closes at its expiry. Real loopback sockets, each
// probe within 2 s.

const PROBE_MS = 2_000;
const KEY = '0123456789abcdef0123456789abcdef';
const WRONG = 'fedcba9876543210fedcba9876543210';
const SHARE_PAGES: RouterPages = {
  ...PAGES,
  denied: { title: 'This site is shared with a key', body: 'Open the link you were given.' },
};

/** `promise`, or a rejection once `ms` have passed. */
function within<T>(promise: Promise<T>, ms = PROBE_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer within ${ms} ms`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

let site: Site;
let other: Site;
let share: LoopbackListener | null = null;
let router: LoopbackRouter | null = null;
let expired: string[] = [];
const cleanups: (() => void)[] = [];

beforeEach(async () => {
  site = await startSite();
  other = await startSite();
  expired = [];
});
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) cleanup();
  await share?.close();
  await router?.close();
  share = null;
  router = null;
  await site.close();
  await other.close();
});

const route = (overrides: Partial<ShareRoute> = {}): ShareRoute => ({
  id: 'share-1',
  bind: '127.0.0.1',
  target: site.port,
  shareSecret: KEY,
  proto: 'http',
  expiresAt: Date.now() + 60_000,
  ...overrides,
});

/** Opens a share on 127.0.0.1 and gives its port. */
async function open(overrides: Partial<ShareRoute> = {}): Promise<number> {
  share = await listenShare(route(overrides), SHARE_PAGES, () => void expired.push('share-1'));
  return share.port;
}

async function get(
  port: number,
  target: string,
  headers: string[] = [],
  host = `127.0.0.1:${port}`,
): Promise<RawResponse> {
  return parseResponse(await within(send(port, request(target, host, headers))));
}

const keyCookie = (port: number, key = KEY) => `share_key_${port}=${key}`;

const upgradeHead = (target: string, headers: string[] = []) =>
  [
    `GET ${target} HTTP/1.1`,
    'Host: 127.0.0.1',
    'Connection: Upgrade',
    'Upgrade: websocket',
    'Sec-WebSocket-Version: 13',
    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
    ...headers,
    '',
    '',
  ].join('\r\n');

/** Makes the site answer upgrades with 101 and echo every byte back as `echo:<bytes>`. */
function echoUpgrades(): http.IncomingMessage[] {
  const heads: http.IncomingMessage[] = [];
  site.server.on('upgrade', (req: http.IncomingMessage, socket: net.Socket) => {
    heads.push(req);
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.on('data', (chunk: Buffer) => socket.write(`echo:${chunk.toString('latin1')}`));
    socket.on('error', () => undefined);
  });
  return heads;
}

describe('a share listener: the key', () => {
  it('refuses a visitor without the key with a page that echoes nothing, and nothing reaches the site', async () => {
    const port = await open();

    const response = await get(port, '/secret?q=<script>', [], 'evil.example');

    expect(response.status).toBe(403);
    expect(response.headers.get('content-type')).toEqual(['text/html; charset=utf-8']);
    expect(response.body).toContain('This site is shared with a key');
    for (const echoed of ['evil.example', 'secret', '<script>', 'share_key'])
      expect(response.body).not.toContain(echoed);
    expect(site.seen).toEqual([]);
  });

  it('refuses a wrong key in the URL or the cookie, a key given twice, and another share’s cookie', async () => {
    const port = await open();

    for (const target of [
      `/?share-key=${WRONG}`,
      `/?share-key=${KEY.toUpperCase()}`,
      '/?share-key=',
      `/?share-key=${KEY}&share-key=${KEY}`,
      `/?share-key=${KEY}0`,
    ])
      expect((await get(port, target)).status, target).toBe(403);
    for (const cookie of [keyCookie(port, WRONG), `share_key_1=${KEY}`, `share_key=${KEY}`])
      expect((await get(port, '/', [`Cookie: ${cookie}`])).status, cookie).toBe(403);
    // A right key with a wrong cookie still trades: the cookie is replaced.
    expect((await get(port, `/?share-key=${KEY}`, [`Cookie: ${keyCookie(port, WRONG)}`])).status).toBe(302);
    expect(site.seen).toEqual([]);
  });

  it('trades the key in the URL for an HttpOnly cookie, then forwards with neither', async () => {
    const port = await open();

    const traded = await get(port, `/shop/cart?a=1&share-key=${KEY}&b=two%20words`);

    expect(traded.status).toBe(302);
    expect(traded.headers.get('location')).toEqual(['/shop/cart?a=1&b=two%20words']);
    expect(traded.headers.get('cache-control')).toEqual(['no-store']);
    const [cookie = ''] = traded.headers.get('set-cookie') ?? [];
    expect(cookie).toMatch(
      new RegExp(`^share_key_${port}=${KEY}; Max-Age=(59|60); Path=/; HttpOnly; SameSite=Lax$`),
    );
    expect(site.seen).toEqual([]);

    const pass = cookie.split(';')[0] ?? '';
    const next = await get(port, '/shop/cart?a=1&b=two%20words', [
      `Cookie: theme=dark; ${pass}; laravel_session=abc`,
    ]);
    const alone = await get(port, '/', [`Cookie: ${pass}`]);

    expect(next.status).toBe(200);
    expect(next.body).toBe('ok /shop/cart?a=1&b=two%20words');
    expect(alone.status).toBe(200);
    expect(site.seen.map((seen) => seen.headers.cookie)).toEqual([
      'theme=dark; laravel_session=abc',
      undefined,
    ]);
    expect(JSON.stringify(site.seen)).not.toContain(KEY);
    expect(JSON.stringify(site.seen)).not.toContain('share_key');
  });

  it('keeps the trade on the share: a target that starts with // stays a path', async () => {
    const port = await open();

    const response = await get(port, `//evil.example/x?share-key=${KEY}`);

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toEqual(['/evil.example/x']);
  });

  it('forwards everything untouched when the key is off', async () => {
    const port = await open({ shareSecret: null });

    const response = await get(port, '/a?share-key=anything');

    expect(response.status).toBe(200);
    expect(response.body).toBe('ok /a?share-key=anything');
  });

  it('strips every share’s key cookie even with the key off, so none reaches another site', async () => {
    const port = await open({ shareSecret: null });

    await get(port, '/', [`Cookie: theme=dark; share_key_5001=${KEY}; share_key=${KEY}`]);

    expect(site.seen[0]?.headers.cookie).toBe('theme=dark');
  });

  it('reads the key in other spellings too, so it is traded or refused, never forwarded', async () => {
    const port = await open();

    const semicolon = await get(port, `/a?x=1;share-key=${KEY}&y=2`);
    const capitals = await get(port, `/a?Share-Key=${KEY}`);
    const encoded = await get(port, `/a?SHARE%2DKEY=${KEY}`);
    const wrong = await get(port, `/a?x=1;share-key=${WRONG}`);
    const wrongCapitals = await get(port, `/a?Share-Key=${WRONG}`);

    expect([semicolon.status, capitals.status, encoded.status]).toEqual([302, 302, 302]);
    expect(semicolon.headers.get('location')).toEqual(['/a?x=1&y=2']);
    expect(capitals.headers.get('location')).toEqual(['/a']);
    expect([wrong.status, wrongCapitals.status]).toEqual([403, 403]);
    expect(site.seen).toEqual([]);
  });
});

describe('a share listener: the proxy rules', () => {
  it('forwards Host as received, to its one site and nowhere else', async () => {
    const port = await open();

    const evil = await get(port, '/', [`Cookie: ${keyCookie(port)}`], 'evil.example');
    const named = await get(port, '/', [`Cookie: ${keyCookie(port)}`], `127.0.0.1:${other.port}`);

    expect([evil.status, named.status]).toEqual([200, 200]);
    expect(site.seen.map((seen) => seen.headers.host)).toEqual(['evil.example', `127.0.0.1:${other.port}`]);
    expect(other.seen).toEqual([]);
  });

  it('refuses an absolute-form target with 400 and CONNECT with 405, even with the cookie', async () => {
    const port = await open();
    const cookie = `Cookie: ${keyCookie(port)}`;

    const absolute = await get(port, `http://127.0.0.1:${other.port}/`, [cookie]);
    const connect = parseResponse(
      await within(
        send(port, request(`127.0.0.1:${other.port}`, `127.0.0.1:${other.port}`, [cookie], 'CONNECT')),
      ),
    );

    expect(absolute.status).toBe(400);
    expect(connect.status).toBe(405);
    expect(site.seen).toEqual([]);
    expect(other.seen).toEqual([]);
  });

  it('replaces the client’s forwarding headers, underscore spellings included, and sends no X-Forwarded-Port', async () => {
    const port = await open();

    await get(port, '/', [
      `Cookie: ${keyCookie(port)}`,
      'X-Forwarded-For: 203.0.113.9',
      'X_Forwarded_For: 203.0.113.9',
      'X-Forwarded-Host: evil.example',
      'X-Forwarded-Proto: https',
      'X-Forwarded-Port: 443',
      'Forwarded: for=203.0.113.9',
    ]);

    const [seen] = site.seen;
    expect(seen?.headers).toMatchObject({
      'x-forwarded-for': '127.0.0.1',
      'x-forwarded-proto': 'http',
      'x-forwarded-host': `127.0.0.1:${port}`,
    });
    expect(seen?.headers['x-forwarded-port']).toBeUndefined();
    expect(seen?.headers.forwarded).toBeUndefined();
    expect(seen?.rawHeaders.filter((name) => /x_forwarded/i.test(name))).toEqual([]);
    expect(JSON.stringify(seen?.rawHeaders)).not.toContain('203.0.113.9');
  });

  it('behind a tunnel, sets a Secure cookie and X-Forwarded-Proto https', async () => {
    const port = await open({ proto: 'https' });

    const traded = await get(port, `/?share-key=${KEY}`, [], 'abc.trycloudflare.com');
    await get(port, '/', [`Cookie: ${keyCookie(port)}`], 'abc.trycloudflare.com');

    expect(traded.headers.get('set-cookie')?.[0]).toMatch(/; HttpOnly; SameSite=Lax; Secure$/);
    expect(site.seen[0]?.headers).toMatchObject({
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'abc.trycloudflare.com',
    });
  });

  it('gives the unreachable page, with no link, when the site does not answer', async () => {
    const port = await open({ target: await freePort() });

    const response = await get(port, '/', [`Cookie: ${keyCookie(port)}`]);

    expect(response.status).toBe(502);
    expect(response.body).toContain('The site is not answering');
    expect(response.body).not.toContain('<a');
  });
});

describe('a share listener: WebSocket', () => {
  it('refuses an upgrade without the cookie, or with the key only in the URL', async () => {
    const heads = echoUpgrades();
    const port = await open();

    const bare = parseResponse(await within(send(port, upgradeHead('/hmr'))));
    const inUrl = parseResponse(await within(send(port, upgradeHead(`/hmr?share-key=${KEY}`))));
    const both = parseResponse(
      await within(send(port, upgradeHead(`/hmr?share-key=${KEY}`, [`Cookie: ${keyCookie(port)}`]))),
    );

    expect([bare.status, inUrl.status, both.status]).toEqual([403, 403, 403]);
    expect(heads).toEqual([]);
  });

  it('passes an upgrade that carries the cookie, without the cookie', async () => {
    const heads = echoUpgrades();
    const port = await open();

    const { socket, response, rest } = await within(
      openUpgrade(port, upgradeHead('/hmr', [`Cookie: theme=dark; ${keyCookie(port)}`])),
    );
    cleanups.push(() => void socket.destroy());

    expect(response.status).toBe(101);
    socket.write('ping');
    expect(await within(readExactly(socket, 'echo:ping', rest))).toBe('echo:ping');
    expect(heads[0]?.headers.cookie).toBe('theme=dark');
  });

  it('refuses an upgrade from another origin on a keyed share, even with the cookie', async () => {
    const heads = echoUpgrades();
    const port = await open();
    const cookie = `Cookie: ${keyCookie(port)}`;

    const foreign = parseResponse(
      await within(send(port, upgradeHead('/hmr', [cookie, 'Origin: http://evil.example']))),
    );
    const opaque = parseResponse(await within(send(port, upgradeHead('/hmr', [cookie, 'Origin: null']))));
    const otherPort = parseResponse(
      await within(send(port, upgradeHead('/hmr', [cookie, `Origin: http://127.0.0.1:${port + 1}`]))),
    );
    const { socket, response } = await within(
      openUpgrade(port, upgradeHead('/hmr', [cookie, 'Origin: HTTP://127.0.0.1'])),
    );
    cleanups.push(() => void socket.destroy());

    expect([foreign.status, opaque.status, otherPort.status]).toEqual([403, 403, 403]);
    // `upgradeHead` sends Host: 127.0.0.1, so this Origin is the share's own.
    expect(response.status).toBe(101);
    expect(heads).toHaveLength(1);
  });
});

describe('a share listener: where it listens', () => {
  it('listens on 127.0.0.1 alone for a tunnel', async () => {
    await open();

    expect(share?.address()?.address).toBe('127.0.0.1');
  });

  it('refuses to bind anything but 127.0.0.1 or a private address: 0.0.0.0, a public address, ::', async () => {
    for (const bind of ['0.0.0.0', '8.8.8.8', '::', '::1', '127.0.0.2', 'localhost', '100.64.0.1'])
      await expect(
        listenShare(route({ bind }), SHARE_PAGES, () => undefined),
        bind,
      ).rejects.toMatchObject({
        code: 'notPrivate',
      });
  });

  it('refuses a route it cannot hold: a port out of range, a malformed key, an unknown scheme', async () => {
    for (const overrides of [
      { target: 0 },
      { target: 65_536 },
      { target: 80.5 },
      { shareSecret: 'abc' },
      { shareSecret: KEY.toUpperCase() },
      { proto: 'ftp' as 'http' },
    ])
      await expect(listenShare(route(overrides), SHARE_PAGES, () => undefined)).rejects.toMatchObject({
        code: 'invalid',
      });
  });

  it('refuses a route whose expiry has passed', async () => {
    await expect(
      listenShare(route({ expiresAt: Date.now() - 1 }), SHARE_PAGES, () => undefined),
    ).rejects.toMatchObject({ code: 'expired' });
  });

  it('refuses an expiry more than eight hours away', async () => {
    const hour = 60 * 60 * 1000;
    await expect(
      listenShare(route({ expiresAt: Date.now() + 8 * hour + 2 * 60_000 }), SHARE_PAGES, () => undefined),
    ).rejects.toMatchObject({ code: 'invalid' });
    share = await listenShare(route({ expiresAt: Date.now() + 8 * hour }), SHARE_PAGES, () => undefined);
    expect(share.port).toBeGreaterThan(0);
  });
});

describe('a share listener: expiry', () => {
  it('closes at its expiry, ending open connections, and says so', async () => {
    echoUpgrades();
    const port = await open({ expiresAt: Date.now() + 400 });
    const { socket, response } = await within(
      openUpgrade(port, upgradeHead('/hmr', [`Cookie: ${keyCookie(port)}`])),
    );
    cleanups.push(() => void socket.destroy());
    expect(response.status).toBe(101);

    await within(new Promise((resolve) => socket.once('close', resolve)));

    expect(expired).toEqual(['share-1']);
    await expect(within(send(port, request('/', '127.0.0.1')))).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    });
  });

  it('serves nothing once the clock passes its expiry, even when no timer has fired (a laptop asleep)', async () => {
    const port = await open({ expiresAt: Date.now() + 60_000 });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 61_000);

    const answer = await within(send(port, request('/', '127.0.0.1', [`Cookie: ${keyCookie(port)}`]))).catch(
      () => '',
    );

    expect(answer).not.toMatch(/^HTTP\/1\.1 200/);
    expect(site.seen).toEqual([]);
    expect(expired).toEqual(['share-1']);
    await vi.waitFor(
      () =>
        expect(within(send(port, request('/', '127.0.0.1')))).rejects.toMatchObject({ code: 'ECONNREFUSED' }),
      { timeout: PROBE_MS },
    );
  });
});

describe('share listeners on the router’s worker', () => {
  async function startRouter(): Promise<{ router: LoopbackRouter; events: ShareEvent[] }> {
    router = await startLoopbackRouter({ port: 0, pages: SHARE_PAGES });
    const events: ShareEvent[] = [];
    router.onShare((event) => void events.push(event));
    return { router, events };
  }

  const portOf = (events: ShareEvent[], index: number): number => {
    const event = events[index];
    if (event === undefined || !('port' in event)) throw new Error(`No port in ${JSON.stringify(event)}`);
    return event.port;
  };

  it('opens a share from setShares, says its port, reopens it when it changes, and closes it when it is gone', async () => {
    const { router, events } = await startRouter();

    router.setShares([route()]);
    await vi.waitFor(() => expect(events).toHaveLength(1), { timeout: PROBE_MS });
    const first = portOf(events, 0);
    expect(events[0]).toEqual({ id: 'share-1', port: first });
    expect((await get(first, '/', [`Cookie: ${keyCookie(first)}`])).body).toBe('ok /');
    expect((await get(first, '/')).body).toContain('This site is shared with a key');

    router.setShares([route({ expiresAt: Date.now() + 120_000 })]);
    await vi.waitFor(() => expect(events).toHaveLength(2), { timeout: PROBE_MS });
    const second = portOf(events, 1);
    expect((await get(second, '/', [`Cookie: ${keyCookie(second)}`])).body).toBe('ok /');
    await expect(within(send(first, request('/', '127.0.0.1')))).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    });

    router.setShares([]);
    await vi.waitFor(
      () =>
        expect(within(send(second, request('/', '127.0.0.1')))).rejects.toMatchObject({
          code: 'ECONNREFUSED',
        }),
      { timeout: PROBE_MS },
    );
  });

  it('says why a share could not open, and when one reached its expiry', async () => {
    const { router, events } = await startRouter();

    router.setShares([
      route({ id: 'everywhere', bind: '0.0.0.0' }),
      route({ id: 'soon', expiresAt: Date.now() + 400 }),
    ]);

    await vi.waitFor(() => expect(events).toHaveLength(3), { timeout: PROBE_MS });
    expect(events).toContainEqual({ id: 'everywhere', error: 'notPrivate' });
    expect(events).toContainEqual({ id: 'soon', port: expect.any(Number) as number });
    expect(events.at(-1)).toEqual({ id: 'soon', error: 'expired' });
  });
});
