import net from 'node:net';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  listenLoopbackHttp,
  startLoopbackRouter,
  type LoopbackRouter,
  type RouterListener,
  type RouterPages,
  type RouterRoute,
} from '../src';
import { PAGES, parseResponse, request, send, startSite, type Site } from './router-support';

// Waking a suspended site (sites Phase 3 plan §3.6, Q16): its route stays, with no port and `wake`. A request to it
// asks the core, once, to start the site and is held (at most 32 per host, at most 30 s); once the route has a port
// it is proxied, and after the wait it gets a starting page that refreshes every 2 s. A site the core won't start
// (it needs approval) gets the stopped page. Every host the router forwarded to is reported as activity. Real
// loopback sockets, each probe within 2 s.

const PROBE_MS = 2_000;
const WAKE_PAGES: RouterPages = {
  ...PAGES,
  starting: { title: 'This site is starting', body: 'It will open in a moment.' },
};

function within<T>(promise: Promise<T>, ms = PROBE_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer within ${ms} ms`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

let site: Site;
let listener: RouterListener | null = null;
let router: LoopbackRouter | null = null;
const routes = new Map<string, RouterRoute>();
let wakes: string[] = [];
let served: string[] = [];

beforeEach(async () => {
  site = await startSite();
  routes.clear();
  routes.set('shop.localhost', { host: 'shop.localhost', port: null, link: null, wake: true });
  wakes = [];
  served = [];
});
afterEach(async () => {
  await listener?.close();
  await router?.close();
  listener = null;
  router = null;
  await site.close();
});

async function open(parkMs = 1_500): Promise<number> {
  listener = await listenLoopbackHttp(0, (host) => routes.get(host), WAKE_PAGES, {
    wake: (host) => void wakes.push(host),
    served: (host) => void served.push(host),
    parkMs,
  });
  return listener.port;
}

const get = (port: number, target = '/') => send(port, request(target, `shop.localhost:${port}`));

describe('a waking route', () => {
  it('holds requests, asks once to wake the site, and proxies them once it has a port', async () => {
    const port = await open();

    const first = get(port, '/a');
    const second = get(port, '/b');
    await vi.waitFor(() => expect(wakes).toEqual(['shop.localhost']), { timeout: PROBE_MS });
    routes.set('shop.localhost', { host: 'shop.localhost', port: site.port, link: null });
    listener?.routesChanged();

    const answers = await within(Promise.all([first, second]));
    expect(answers.map((answer) => parseResponse(answer).body)).toEqual(['ok /a', 'ok /b']);
    expect(wakes).toEqual(['shop.localhost']);
    expect(served).toContain('shop.localhost');
  });

  it('gives the starting page after the wait, refreshing every 2 s', async () => {
    const port = await open(200);

    const response = parseResponse(await within(get(port)));

    expect(response.status).toBe(503);
    expect(response.body).toContain('This site is starting');
    expect(response.body).toContain('<meta http-equiv="refresh" content="2">');
    expect(site.seen).toEqual([]);
  });

  it('gives the stopped page when the core won’t wake the site (it needs approval)', async () => {
    const port = await open();

    const held = get(port);
    await vi.waitFor(() => expect(wakes).toHaveLength(1), { timeout: PROBE_MS });
    routes.set('shop.localhost', { host: 'shop.localhost', port: null, link: null });
    listener?.routesChanged();

    const response = parseResponse(await within(held));
    expect(response.status).toBe(503);
    expect(response.body).toContain(PAGES.stopped.title);
    expect(site.seen).toEqual([]);
  });

  it('refuses a 33rd request held for one site with 503 at once', async () => {
    const port = await open();
    const held = Array.from({ length: 32 }, () => get(port));
    await vi.waitFor(() => expect(wakes).toHaveLength(1), { timeout: PROBE_MS });

    const extra = parseResponse(await within(get(port), 1_000));

    expect(extra.status).toBe(503);
    routes.set('shop.localhost', { host: 'shop.localhost', port: site.port, link: null });
    listener?.routesChanged();
    expect((await within(Promise.all(held))).every((answer) => parseResponse(answer).status === 200)).toBe(
      true,
    );
  });

  // #347 item 4: a held request whose client went away gives its place back, so it can't block the site's next one.
  it('frees the place of a held request whose client went away', async () => {
    const port = await open();
    const gone = Array.from({ length: 32 }, () => {
      const socket = net.connect({ host: '127.0.0.1', port }, () =>
        socket.write(request('/', `shop.localhost:${port}`)),
      );
      socket.on('error', () => undefined);
      return socket;
    });
    await vi.waitFor(() => expect(wakes).toHaveLength(1), { timeout: PROBE_MS });
    expect(parseResponse(await within(get(port), 1_000)).status).toBe(503); // all 32 are held

    for (const socket of gone) socket.destroy();
    await new Promise((resolve) => setTimeout(resolve, 200));
    const fresh = get(port, '/fresh');
    const early = await Promise.race([
      fresh.then(() => 'answered'),
      new Promise((resolve) => setTimeout(() => resolve('held'), 300)),
    ]);

    expect(early).toBe('held');
    routes.set('shop.localhost', { host: 'shop.localhost', port: site.port, link: null });
    listener?.routesChanged();
    expect(parseResponse(await within(fresh)).body).toBe('ok /fresh');
  });

  it('serves a stopped site’s page at once when its route doesn’t wake', async () => {
    routes.set('shop.localhost', { host: 'shop.localhost', port: null, link: null });
    const port = await open();

    expect(parseResponse(await within(get(port))).status).toBe(503);
    expect(wakes).toEqual([]);
  });
});

describe('the router’s worker', () => {
  it('tells the core about a wake, and the hosts it served', async () => {
    router = await startLoopbackRouter({ port: 0, pages: WAKE_PAGES, activityMs: 100 });
    const woken: string[] = [];
    const active: string[][] = [];
    router.onWake((host) => void woken.push(host));
    router.onActivity((hosts) => void active.push(hosts));
    router.setRoutes([{ host: 'shop.localhost', port: null, link: null, wake: true }]);
    const port = router.port;

    const held = send(port, request('/', `shop.localhost:${port}`));
    await vi.waitFor(() => expect(woken).toEqual(['shop.localhost']), { timeout: PROBE_MS });
    router.setRoutes([{ host: 'shop.localhost', port: site.port, link: null }]);

    expect(parseResponse(await within(held)).body).toBe('ok /');
    await vi.waitFor(() => expect(active).toContainEqual(['shop.localhost']), { timeout: PROBE_MS });
  });
});
