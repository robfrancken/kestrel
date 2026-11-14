import http from 'node:http';
import type { AddressInfo } from 'node:net';

import type { EgressPurpose } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createEgressGate, memoryLedgerSink } from '../src';

// Redirects and the headers that carry a key (WP 5.16 PR 2, plan §3.2): a hop to another origin drops `x-api-key` and
// `api-key` as it drops `authorization`, for every caller; a caller that asks for `redirect: 'error'` (the AI
// providers) gets IO_ERROR for a 3xx, and no second request is made.

const purpose: EgressPurpose = { applet: 'core', reason: 'ai', source: { kind: 'provider', id: 'ai:p1' } };

let server: http.Server;
let port: number;
let seen: { path: string; headers: http.IncomingHttpHeaders }[];
let routes: Record<string, (res: http.ServerResponse) => void>;

beforeEach(async () => {
  seen = [];
  routes = {};
  server = http.createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    seen.push({ path, headers: req.headers });
    const route = routes[path];
    if (route) route(res);
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const newGate = () => createEgressGate({ sink: memoryLedgerSink() });

describe('gate.fetch redirects and keys', () => {
  it('x-api-key and api-key are dropped on a cross-origin hop', async () => {
    // 127.0.0.1 and localhost are different origins on the same server.
    routes['/a'] = (res) => res.writeHead(302, { location: `http://localhost:${port}/b` }).end();
    routes['/b'] = (res) => res.end('ok');
    const headers = { 'x-api-key': 'sk-ant-canary', 'api-key': 'azure-canary', accept: 'application/json' };
    await (await newGate().fetch(`http://127.0.0.1:${port}/a`, { headers }, purpose)).text();
    expect(seen.map((s) => s.path)).toEqual(['/a', '/b']);
    expect(seen[0]?.headers).toMatchObject({ 'x-api-key': 'sk-ant-canary', 'api-key': 'azure-canary' });
    expect(seen[1]?.headers['x-api-key']).toBeUndefined();
    expect(seen[1]?.headers['api-key']).toBeUndefined();
    expect(seen[1]?.headers.accept).toBe('application/json');
  });

  it('keeps them on a hop to the same origin', async () => {
    routes['/a'] = (res) => res.writeHead(307, { location: '/b' }).end();
    routes['/b'] = (res) => res.end('ok');
    await (
      await newGate().fetch(`http://127.0.0.1:${port}/a`, { headers: { 'x-api-key': 'k' } }, purpose)
    ).text();
    expect(seen[1]?.headers['x-api-key']).toBe('k');
  });

  it.each([301, 302, 303, 307, 308, 300])(
    'redirect: error turns a %i into IO_ERROR without a second request',
    async (status) => {
      routes['/a'] = (res) => res.writeHead(status, { location: '/b' }).end('moved');
      routes['/b'] = (res) => res.end('ok');
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const error = await newGate()
        .fetch(`http://127.0.0.1:${port}/a`, { headers: { 'x-api-key': 'k' } }, purpose, {
          redirect: 'error',
        })
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'IO_ERROR', message: '127.0.0.1 answered with a redirect' });
      expect(JSON.stringify(error)).not.toContain('/a');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(seen.map((s) => s.path)).toEqual(['/a']);
    },
  );

  it('redirect: error leaves an answer that isn’t a redirect alone', async () => {
    routes['/a'] = (res) => res.writeHead(404).end('none');
    const response = await newGate().fetch(`http://127.0.0.1:${port}/a`, {}, purpose, { redirect: 'error' });
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('none');
  });
});
