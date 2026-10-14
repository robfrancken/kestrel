import http from 'node:http';
import type { AddressInfo } from 'node:net';

import type { EgressPurpose } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createEgressGate, memoryLedgerSink } from '../src';

// The gate's fetch (suite principles §3.2): redirects are followed by hand so that every hop is checked and recorded;
// only https leaves the machine (http is for loopback); the ledger gets host and port, never a path or credentials.

const purpose: EgressPurpose = { applet: 'shell', reason: 'update', source: { kind: 'update' } };

let server: http.Server;
let base: string;
let routes: Record<string, (res: http.ServerResponse) => void>;

beforeEach(async () => {
  routes = {};
  server = http.createServer((req, res) => {
    const route = routes[new URL(req.url ?? '/', 'http://x').pathname];
    if (route) route(res);
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const redirect =
  (location: string, status = 302) =>
  (res: http.ServerResponse) =>
    res.writeHead(status, { location }).end();

const newGate = (loopback: 'exempt' | 'listed' = 'exempt') => {
  const sink = memoryLedgerSink();
  return createEgressGate({ sink, loopback, now: () => new Date('2026-10-14T12:00:00.000Z') });
};

describe('gate.fetch', () => {
  it('fetches from loopback over http', async () => {
    routes['/ok'] = (res) => res.end('fine');
    const gate = newGate();
    const response = await gate.fetch(`${base}/ok`, {}, purpose);
    expect(await response.text()).toBe('fine');
    expect(gate.ledger()).toEqual([]);
  });

  it('refuses http to a host outside the machine, even with a rule', async () => {
    const gate = newGate();
    gate.allow({ host: 'updates.example.com', protocol: 'https', purpose });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await expect(gate.fetch('http://updates.example.com/latest.yml', {}, purpose)).rejects.toMatchObject({
      code: 'EGRESS_DENIED',
      data: { host: 'updates.example.com', port: 80 },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses a host no https rule allows, before fetching', async () => {
    const gate = newGate();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await expect(gate.fetch('https://unlisted.example.com/x', {}, purpose)).rejects.toMatchObject({
      code: 'EGRESS_DENIED',
      data: { host: 'unlisted.example.com', port: 443 },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(gate.ledger()).toEqual([
      expect.objectContaining({ host: 'unlisted.example.com', port: 443, protocol: 'https', blocked: 1 }),
    ]);
  });

  it('refuses a redirect to an unlisted host at the redirect', async () => {
    routes['/start'] = redirect('https://unlisted.example.com/next');
    const gate = newGate();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await expect(gate.fetch(`${base}/start`, {}, purpose)).rejects.toMatchObject({
      code: 'EGRESS_DENIED',
      data: { host: 'unlisted.example.com', port: 443 },
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual' });
  });

  it('follows allowed redirects, relative ones included, and records every hop in listed mode', async () => {
    const port = (server.address() as AddressInfo).port;
    routes['/a'] = redirect(`http://localhost:${port}/b`, 301);
    routes['/b'] = redirect('/c', 307);
    routes['/c'] = (res) => res.end('arrived');
    const gate = newGate('listed');
    const response = await gate.fetch(`${base}/a`, {}, purpose);
    expect(await response.text()).toBe('arrived');
    const rows = gate.ledger().map((row) => [row.host, row.port, row.count]);
    expect(rows).toEqual(
      expect.arrayContaining([
        ['127.0.0.1', port, 1],
        ['localhost', port, 2],
      ]),
    );
  });

  it('gives up after five redirects', async () => {
    routes['/loop'] = redirect('/loop');
    const gate = newGate();
    await expect(gate.fetch(`${base}/loop`, {}, purpose)).rejects.toMatchObject({ code: 'IO_ERROR' });
  });

  it('turns a POST into a GET without a body on a 303', async () => {
    let method = '';
    routes['/post'] = redirect('/landing', 303);
    routes['/landing'] = (res) => res.end('landed');
    server.prependListener('request', (req: http.IncomingMessage) => {
      if (req.url === '/landing') method = req.method ?? '';
    });
    const gate = newGate();
    const response = await gate.fetch(`${base}/post`, { method: 'POST', body: 'x' }, purpose);
    expect(await response.text()).toBe('landed');
    expect(method).toBe('GET');
  });

  it('records host and port only: no path or query string', async () => {
    routes['/private/path'] = (res) => res.end('ok');
    const gate = newGate('listed');
    const port = (server.address() as AddressInfo).port;
    await (await gate.fetch(`http://127.0.0.1:${port}/private/path?token=s3cret`, {}, purpose)).text();
    expect(gate.ledger()).toHaveLength(1);
    const text = JSON.stringify(gate.ledger());
    for (const secret of ['private', 'token', 's3cret']) expect(text).not.toContain(secret);
  });

  it('fetches no URL with credentials in it, and records nothing', async () => {
    const gate = newGate('listed');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const port = (server.address() as AddressInfo).port;
    await expect(gate.fetch(`http://ada:hunter2@127.0.0.1:${port}/`, {}, purpose)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(gate.ledger()).toEqual([]);
  });

  it('fetches only http and https URLs', async () => {
    const gate = newGate();
    await expect(gate.fetch('file:///etc/passwd', {}, purpose)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('drops credential headers on a redirect to another origin', async () => {
    const port = (server.address() as AddressInfo).port;
    const seen: (string | undefined)[] = [];
    server.prependListener('request', (req: http.IncomingMessage) => seen.push(req.headers.authorization));
    routes['/a'] = redirect(`http://localhost:${port}/b`);
    routes['/b'] = (res) => res.end('ok');
    const gate = newGate();
    await (await gate.fetch(`${base}/a`, { headers: { authorization: 'Bearer t0ken' } }, purpose)).text();
    expect(seen).toEqual(['Bearer t0ken', undefined]);
  });

  it('keeps the URL out of a refusal', async () => {
    const gate = newGate();
    const error = await gate
      .fetch('https://ada:hunter2@unlisted.example.com/p?token=s3cret', {}, purpose)
      .then(
        () => null,
        (e: unknown) => e,
      );
    const text = JSON.stringify(error) + String((error as Error).message);
    for (const secret of ['ada', 'hunter2', '/p', 's3cret']) expect(text).not.toContain(secret);
  });
});
