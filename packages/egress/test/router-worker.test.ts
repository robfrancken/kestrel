import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { listenLoopback, startLoopbackRouter, type LoopbackRouter } from '../src';
import { PAGES, parseResponse, request, send, startSite, type Site } from './router-support';

// The router on its worker thread (plan §3.2): started from worker.ts, as the core starts the built router-worker.js,
// so proxied traffic never blocks the core's RPC.

const crashing = fileURLToPath(new URL('fixtures/crashing-router-worker.mjs', import.meta.url));

let router: LoopbackRouter | null = null;
let site: Site | null = null;

afterEach(async () => {
  await router?.close();
  await site?.close();
  router = null;
  site = null;
});

describe('startLoopbackRouter', () => {
  it('starts the router in a worker thread, and routes take effect when set', async () => {
    router = await startLoopbackRouter({ port: 0, pages: PAGES });
    site = await startSite();
    const host = `shop.localhost:${router.port}`;
    const port = router.port;

    expect(parseResponse(await send(port, request('/', host))).status).toBe(404);
    router.setRoutes([{ host: 'shop.localhost', port: site.port, link: null }]);
    await vi.waitFor(async () =>
      expect(parseResponse(await send(port, request('/a', host))).body).toBe('ok /a'),
    );
    router.setRoutes([]);
    await vi.waitFor(async () =>
      expect(parseResponse(await send(port, request('/', host))).status).toBe(404),
    );
  });

  it('close frees the port, and can be called again', async () => {
    router = await startLoopbackRouter({ port: 0, pages: PAGES });
    const { port } = router;
    const exits: (Error | null)[] = [];
    router.onExit((error) => exits.push(error));

    await router.close();
    await router.close();

    const again = await listenLoopback(() => undefined, port);
    await again.close();
    expect(exits).toEqual([]);
  });

  it('rejects with routerPortInUse when the port is taken', async () => {
    const taken = await listenLoopback(() => undefined);
    try {
      await expect(startLoopbackRouter({ port: taken.port, pages: PAGES })).rejects.toMatchObject({
        code: 'IO_ERROR',
        data: { reason: 'routerPortInUse', port: taken.port },
      });
    } finally {
      await taken.close();
    }
  });

  it('rejects when the worker cannot start', async () => {
    await expect(
      startLoopbackRouter({
        port: 0,
        pages: PAGES,
        workerFile: fileURLToPath(new URL('missing.mjs', import.meta.url)),
      }),
    ).rejects.toMatchObject({ code: 'INTERNAL' });
  });

  it('tells onExit listeners when the worker crashes', async () => {
    router = await startLoopbackRouter({ port: 0, pages: PAGES, workerFile: crashing });
    const exited = new Promise<Error | null>((resolve) => router?.onExit(resolve));

    router.setRoutes([]);

    expect(await exited).toMatchObject({ message: 'The router worker crashed' });
    await router.close();
  });
});
