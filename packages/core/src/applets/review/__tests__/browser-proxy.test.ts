import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { suiteError, type EgressPurpose } from '@suite/contracts';
import { createEgressGate, memoryLedgerSink, type EgressGate } from '@suite/egress';
import type { OriginPort } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { reviewProxy } from '../browser/proxy';
import { createBrowsers, type Browsers } from '../browser/service';
import { createTestedAs } from '../tested-as';
import { harness, type Harness } from './fakes';

// Review Phase 3 plan §3.1.4 and review focus 1 and 2 (REVIEW-18): the core's review windows with the real proxy and a
// real egress gate. Opening a window starts the proxy with the window's credentials and its loopback origins, and gives
// the gate the hosts the window may reach. A page then reaches only those, through the gate: a host outside the lists,
// a name rebound to this machine or the LAN, a port the window doesn't list and the app's dev server are refused, and
// the strip lists what the proxy refused. Names resolve through a fake lookup; public addresses dial an echo server.

const app: OriginPort = { id: 'app', windowId: 'w-app' };
const DEV_SERVER = 'http://localhost:5173/';

interface Opened {
  port: number;
  username: string;
  password: string;
}

let roots: string[] = [];
let h: Harness;
let gate: EgressGate;
let browsers: Browsers;
let opened: Opened[];
let dialled: string[];
let emitted: { reason: string; host?: string; port?: number }[];
let site: http.Server;
let sitePort: number;
let echo: net.Server;
let echoPort: number;

const lookups: Record<string, string[]> = {
  'staging.acme.example': ['203.0.113.10'],
  'cdn.acme.example': ['203.0.113.11'],
  'rebound.acme.example': ['127.0.0.1'],
  'lan.acme.example': ['10.0.0.5'],
  'metadata.acme.example': ['169.254.169.254'],
};

const listen = (server: net.Server): Promise<number> =>
  new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port)),
  );
const close = (server: net.Server): Promise<void> => new Promise((resolve) => server.close(() => resolve()));

beforeEach(async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'suite-review-proxy-'));
  roots.push(root);
  h = harness(undefined, path.join(root, 'evidence'));
  gate = createEgressGate({ sink: memoryLedgerSink(), loopback: 'exempt' });
  opened = [];
  dialled = [];
  emitted = [];
  site = http.createServer((_req, res) => res.writeHead(200, { 'Content-Length': '2' }).end('ok'));
  sitePort = await listen(site);
  echo = net.createServer((socket) => socket.pipe(socket));
  echoPort = await listen(echo);
  const ok = () => Promise.resolve(null);
  browsers = createBrowsers({
    store: h.store,
    session: (sessionId) => {
      const row = h.store.reviewSessions.get(sessionId);
      if (row === null) throw suiteError('NOT_FOUND', `Session ${sessionId} not found`);
      return row;
    },
    evidence: h.service.evidence,
    main: {
      open: (params) => {
        opened.push({ ...params.proxy });
        return Promise.resolve(null);
      },
      navigate: ok,
      allow: ok,
      capture: () => Promise.reject(new Error('not captured here')),
      overlay: ok,
      close: ok,
      sync: ok,
    },
    startProxy: reviewProxy(
      gate,
      { ELECTRON_RENDERER_URL: DEV_SERVER },
      {
        lookup: (host) => Promise.resolve(lookups[host] ?? []),
        dial: (address, port) => {
          dialled.push(`${address}:${port}`);
          return net.connect({ host: '127.0.0.1', port: address.startsWith('127.') ? port : echoPort });
        },
      },
    ),
    // These windows open URL targets: no site, so no personas to sign in as.
    siteUrl: () => Promise.resolve(null),
    personas: () => Promise.resolve(null),
    login: () => Promise.resolve(null),
    testedAs: createTestedAs(),
    gate,
    emit: (_origin, change) => void emitted.push(change),
    newId: (() => {
      let n = 0;
      return () => `id-${++n}`;
    })(),
    now: () => h.clock.now,
  });
});

afterEach(async () => {
  await browsers.closeAll();
  await close(site);
  await close(echo);
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots = [];
});

async function openAt(url: string) {
  const session = await h.service.sessions.start(
    {
      repository: { host: 'github.com', owner: 'acme', name: 'shop' },
      number: 128,
      checklist: { kind: 'builtIn' },
    },
    h.signal,
  );
  h.service.sessions.update(session.id, { target: { kind: 'url', url } });
  const browser = await browsers.open({ sessionId: session.id }, app, h.signal);
  return { browser, proxy: opened.at(-1)! };
}

/** What the proxy answers a request (CONNECT or absolute-form GET) sent with `proxy`'s credentials: its status. */
function through(proxy: Opened, request: string, password = proxy.password): Promise<number> {
  const auth = Buffer.from(`${proxy.username}:${password}`).toString('base64');
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port: proxy.port }, () =>
      socket.write(`${request}\r\nProxy-Authorization: Basic ${auth}\r\nConnection: close\r\n\r\n`),
    );
    let head = '';
    socket.on('data', (chunk: Buffer) => {
      head += chunk.toString('latin1');
      const status = /^HTTP\/1\.1 (\d{3})/.exec(head);
      if (status) {
        socket.destroy();
        resolve(Number(status[1]));
      }
    });
    socket.on('error', reject);
    socket.on('close', () => reject(new Error('closed without an answer')));
  });
}

const connect = (proxy: Opened, authority: string, password?: string) =>
  through(proxy, `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}`, password);
const get = (proxy: Opened, authority: string) =>
  through(proxy, `GET http://${authority}/ HTTP/1.1\r\nHost: ${authority}`);

const browse = (id: string): EgressPurpose => ({
  applet: 'review',
  reason: 'browse',
  source: { kind: 'reviewWindow', id },
});

describe('the proxy the core starts for its review windows', () => {
  it('reaches the target only with the window’s credentials, through the gate, and lists it in the ledger', async () => {
    const { browser, proxy } = await openAt('https://staging.acme.example/orders');
    expect(proxy.port).toBeGreaterThan(0);

    expect(await connect(proxy, 'staging.acme.example:443', 'not-the-password')).toBe(407);
    expect(await connect(proxy, 'staging.acme.example:443')).toBe(200);
    expect(dialled).toEqual(['203.0.113.10:443']);
    expect(gate.ledger()).toEqual([
      expect.objectContaining({ host: 'staging.acme.example', port: 443, source: browse(browser.id).source }),
    ]);
  });

  it('refuses a host outside the window’s lists, and lists it in the strip', async () => {
    const { browser, proxy } = await openAt('https://staging.acme.example/');

    expect(await connect(proxy, 'evil.example:443')).toBe(403);
    expect(dialled).toEqual([]);
    expect(browsers.list(app)[0]?.blocked).toEqual([{ host: 'evil.example', port: 443, count: 1 }]);
    expect(emitted).toEqual([{ browserId: browser.id, reason: 'blocked', host: 'evil.example', port: 443 }]);
  });

  it('refuses an allowed name that resolves to this machine, the LAN or a metadata address (DNS rebinding)', async () => {
    const { browser, proxy } = await openAt('https://staging.acme.example/');
    for (const host of ['rebound.acme.example', 'lan.acme.example', 'metadata.acme.example'])
      await browsers.allow({ browserId: browser.id, host, port: 443, remember: false }, app);

    for (const host of ['rebound.acme.example', 'lan.acme.example', 'metadata.acme.example'])
      expect(await connect(proxy, `${host}:443`)).toBe(403);
    expect(dialled).toEqual([]);
    expect(gate.ledger()).toEqual([]);
    expect(
      browsers
        .list(app)[0]
        ?.blocked.map((b) => b.host)
        .sort(),
    ).toEqual(['lan.acme.example', 'metadata.acme.example', 'rebound.acme.example']);
  });

  it('reaches loopback only at the target’s origin, and never the app’s dev server, even when allowed', async () => {
    const { browser, proxy } = await openAt(`http://127.0.0.1:${sitePort}/`);
    await browsers.allow({ browserId: browser.id, host: 'localhost', port: 5173, remember: false }, app);

    expect(await get(proxy, `127.0.0.1:${sitePort}`)).toBe(200);
    expect(await get(proxy, '127.0.0.1:3306')).toBe(403);
    expect(await connect(proxy, '127.0.0.1:3306')).toBe(403);
    expect(await get(proxy, 'localhost:5173')).toBe(403);
    expect(await get(proxy, '127.0.0.1:5173')).toBe(403);
    // Plain http never leaves the machine, even to a host the window may reach over https.
    await browsers.allow({ browserId: browser.id, host: 'cdn.acme.example', port: 80, remember: false }, app);
    expect(await get(proxy, 'cdn.acme.example')).toBe(403);
    expect(dialled).toEqual([`127.0.0.1:${sitePort}`]);
  });

  it('lists at most ten of the proxy’s refusals a second per window, so a page can’t flood the core', async () => {
    const { proxy } = await openAt('https://staging.acme.example/');
    for (let i = 0; i < 15; i++) expect(await connect(proxy, `x${i}.evil.example:443`)).toBe(403);
    expect(emitted).toHaveLength(10);

    h.clock.now = new Date(h.clock.now.getTime() + 1_000);
    expect(await connect(proxy, 'late.evil.example:443')).toBe(403);
    expect(emitted).toHaveLength(11);
  });

  it('revokes the window’s rules and stops the proxy when the last window closes', async () => {
    const { browser, proxy } = await openAt('https://staging.acme.example/');
    await browsers.close(browser.id, app);

    expect(() =>
      gate.checkOwn({ host: 'staging.acme.example', port: 443, protocol: 'https' }, browse(browser.id)),
    ).toThrow();
    await expect(connect(proxy, 'staging.acme.example:443')).rejects.toThrow();
  });
});
