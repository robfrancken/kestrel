import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  startLoopbackRouter,
  type LocalUiEvent,
  type LocalUiRoute,
  type LoopbackListener,
  type LoopbackRouter,
} from '../src';
import { listenLocalUi } from '../src/router/local-ui';
import {
  freePort,
  openUpgrade,
  PAGES,
  parseResponse,
  request,
  send,
  startSite,
  type Site,
} from './router-support';

// #886's follow-up: a local web UI (Mailpit's, RustFS's console) behind the router. A fake UI stands in for Mailpit on
// a port only the core knows; the listener serves the advertised port and forwards only for a Host of 127.0.0.1:<port>
// or localhost:<port>. A page that rebinds its DNS to 127.0.0.1 sends its own name as Host and gets 421, and a page of
// another site that calls 127.0.0.1 straight names itself in Origin and gets 403; neither reaches the UI. Real loopback
// sockets.

let ui: Site;
let listener: LoopbackListener | null = null;
let router: LoopbackRouter | null = null;

beforeEach(async () => {
  ui = await startSite();
});
afterEach(async () => {
  await listener?.close();
  await router?.close();
  listener = null;
  router = null;
  await ui.close();
});

async function listen(): Promise<number> {
  const port = await freePort();
  listener = await listenLocalUi({ id: 'native:mailpit-1', port, target: ui.port }, PAGES);
  return port;
}

const status = (answer: string): number => parseResponse(answer).status;

describe('a local web UI behind the router', () => {
  it('forwards a request for 127.0.0.1 or localhost on its own port, Host as sent', async () => {
    const port = await listen();
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `LOCALHOST:${port}`]) {
      const answer = await send(port, request('/api/v1/messages?limit=1', host));
      expect(status(answer), host).toBe(200);
      expect(parseResponse(answer).body).toBe('ok /api/v1/messages?limit=1');
    }
    expect(ui.seen.map((seen) => seen.headers.host)).toEqual([
      `127.0.0.1:${port}`,
      `localhost:${port}`,
      `LOCALHOST:${port}`,
    ]);
  });

  it('refuses any other Host with 421, and nothing reaches the UI', async () => {
    const port = await listen();
    for (const host of [
      `attacker.example:${port}`,
      'attacker.example',
      `127.0.0.1:${port + 1}`,
      '127.0.0.1',
      'localhost',
      `[::1]:${port}`,
      `127.0.0.1.:${port}`,
      `localhost.attacker.example:${port}`,
    ]) {
      const answer = await send(port, request('/api/v1/messages', host));
      expect(status(answer), host).toBe(421);
    }
    expect(await send(port, request('/', null)).then(status)).toBe(400);
    expect(ui.seen).toEqual([]);
  });

  it('refuses a request another site’s page sends, and lets the UI’s own page through', async () => {
    const port = await listen();
    const host = `127.0.0.1:${port}`;
    const from = (origin: string) =>
      send(port, request('/api/v1/messages', host, [`Origin: ${origin}`], 'DELETE')).then(status);
    expect(await from('https://attacker.example')).toBe(403);
    expect(await from('null')).toBe(403);
    expect(await from(`http://localhost:${port}`)).toBe(200);
    expect(await from(`http://${host}`)).toBe(200);
    expect(ui.seen.map((seen) => seen.method)).toEqual(['DELETE', 'DELETE']);
  });

  it('refuses a WebSocket from another site’s page, or for another Host', async () => {
    const port = await listen();
    const upgrade = (host: string, origin: string) =>
      [
        'GET /api/events HTTP/1.1',
        `Host: ${host}`,
        'Connection: Upgrade',
        'Upgrade: websocket',
        `Origin: ${origin}`,
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        '',
        '',
      ].join('\r\n');
    const own = `127.0.0.1:${port}`;
    for (const [host, origin, expected] of [
      [own, 'https://attacker.example', 403],
      [`attacker.example:${port}`, `http://attacker.example:${port}`, 421],
    ] as const) {
      const { socket, response } = await openUpgrade(port, upgrade(host, origin));
      expect(response.status, `${host} ${origin}`).toBe(expected);
      socket.destroy();
    }
    expect(ui.seen).toEqual([]);
  });

  it('won’t listen for a route that isn’t valid', async () => {
    for (const route of [
      { id: 'a', port: 0, target: ui.port },
      { id: 'b', port: 70_000, target: ui.port },
      { id: 'c', port: ui.port, target: ui.port },
      { id: 'd', port: 8025, target: 1.5 },
    ])
      await expect(listenLocalUi(route, PAGES), route.id).rejects.toMatchObject({ code: 'invalid' });
  });
});

describe('the router’s local UIs', () => {
  it('opens a listener per route in its worker, and closes one whose route is gone', async () => {
    router = await startLoopbackRouter({ port: await freePort(), pages: PAGES });
    const events: LocalUiEvent[] = [];
    router.onLocalUi((event) => events.push(event));
    const port = await freePort();
    const route: LocalUiRoute = { id: 'generated:site-1:mailpit', port, target: ui.port };
    router.setLocalUis([route]);
    await expect.poll(() => events).toEqual([{ id: route.id, port }]);
    expect(status(await send(port, request('/', `localhost:${port}`)))).toBe(200);
    expect(status(await send(port, request('/', `attacker.example:${port}`)))).toBe(421);

    router.setLocalUis([]);
    await expect
      .poll(() => send(port, request('/', `localhost:${port}`)).catch(() => 'closed'))
      .toBe('closed');
  });

  it('says why a route couldn’t listen', async () => {
    router = await startLoopbackRouter({ port: await freePort(), pages: PAGES });
    const events: LocalUiEvent[] = [];
    router.onLocalUi((event) => events.push(event));
    // The UI's own port is taken: by the UI itself here.
    router.setLocalUis([{ id: 'native:mailpit-1', port: ui.port, target: await freePort() }]);
    await expect.poll(() => events).toEqual([{ id: 'native:mailpit-1', error: 'EADDRINUSE' }]);
  });
});
