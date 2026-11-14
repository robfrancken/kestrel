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

// ROB-179 (security review of #248): a public server must not be able to aim the gate's fetch at this machine, or
// carry a request's body to another origin. These probes put a stubbed public host in front of the real loopback
// server above, and watch what reaches each.
describe('gate.fetch redirects from a public host (ROB-179)', () => {
  const PUBLIC = 'https://public.example.test';
  const API = 'https://api.example.test';
  const realFetch = globalThis.fetch;
  /** Every request the network saw: the stubbed public hosts answer from `answers`, loopback is real. */
  let network: { url: string; init: RequestInit | undefined }[];
  /** Paths the real loopback server was asked for. */
  let reachedLocal: string[];

  const stubNetwork = (answers: Record<string, () => Response>): void => {
    vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      network.push({ url, init });
      const answer = answers[url];
      return answer ? Promise.resolve(answer()) : realFetch(input, init);
    });
  };
  const redirectTo = (location: string, status: number) => (): Response =>
    new Response(null, { status, headers: { location } });
  const publicGate = (loopback: 'exempt' | 'listed' = 'exempt') => {
    const gate = newGate(loopback);
    for (const host of ['public.example.test', 'api.example.test'])
      gate.allow({ host, port: 443, protocol: 'https', purpose });
    return gate;
  };

  beforeEach(() => {
    network = [];
    reachedLocal = [];
    server.prependListener('request', (req: http.IncomingMessage) => reachedLocal.push(req.url ?? ''));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  for (const status of [301, 302, 303, 307, 308])
    it(`refuses a ${status} from a public host to loopback, sends nothing there, and records the hop`, async () => {
      const port = (server.address() as AddressInfo).port;
      routes['/admin'] = (res) => res.end('local secret');
      stubNetwork({ [`${PUBLIC}/start`]: redirectTo(`http://127.0.0.1:${port}/admin`, status) });
      const gate = publicGate();
      await expect(
        gate.fetch(`${PUBLIC}/start`, { method: 'POST', body: 'payload' }, purpose),
      ).rejects.toMatchObject({ code: 'EGRESS_DENIED', data: { host: '127.0.0.1', port } });
      expect(reachedLocal).toEqual([]);
      expect(gate.ledger()).toEqual(
        expect.arrayContaining([expect.objectContaining({ host: '127.0.0.1', port, blocked: 1, count: 0 })]),
      );
    });

  it('refuses a public host’s redirect to localhost and to [::1] as well', async () => {
    const port = (server.address() as AddressInfo).port;
    stubNetwork({
      [`${PUBLIC}/a`]: redirectTo(`http://localhost:${port}/admin`, 302),
      [`${PUBLIC}/b`]: redirectTo(`http://[::1]:${port}/admin`, 302),
    });
    const gate = publicGate();
    await expect(gate.fetch(`${PUBLIC}/a`, {}, purpose)).rejects.toMatchObject({ code: 'EGRESS_DENIED' });
    await expect(gate.fetch(`${PUBLIC}/b`, {}, purpose)).rejects.toMatchObject({ code: 'EGRESS_DENIED' });
    expect(reachedLocal).toEqual([]);
  });

  it('still follows a redirect from loopback to loopback', async () => {
    routes['/a'] = redirect('/b', 307);
    routes['/b'] = (res) => res.end('arrived');
    const gate = newGate();
    expect(await (await gate.fetch(`${base}/a`, { method: 'POST', body: 'x' }, purpose)).text()).toBe(
      'arrived',
    );
  });

  for (const [status, method] of [
    [307, 'POST'],
    [308, 'POST'],
    [302, 'PUT'],
    [301, 'PATCH'],
  ] as const)
    it(`refuses a ${status} of a ${method} to another origin rather than resend its body`, async () => {
      stubNetwork({
        [`${PUBLIC}/write`]: redirectTo(`${API}/write`, status),
        [`${API}/write`]: () => new Response('taken'),
      });
      const gate = publicGate();
      await expect(gate.fetch(`${PUBLIC}/write`, { method, body: 'payload' }, purpose)).rejects.toMatchObject(
        {
          code: 'EGRESS_DENIED',
          data: { host: 'api.example.test', port: 443 },
        },
      );
      expect(network.map((n) => n.url)).toEqual([`${PUBLIC}/write`]);
      expect(gate.ledger()).toEqual(
        expect.arrayContaining([expect.objectContaining({ host: 'api.example.test', blocked: 1, count: 0 })]),
      );
    });

  it('follows a redirect that carries no body to another origin, and one that carries it to the same origin', async () => {
    stubNetwork({
      [`${PUBLIC}/read`]: redirectTo(`${API}/read`, 307),
      [`${API}/read`]: () => new Response('read'),
      [`${PUBLIC}/write`]: redirectTo(`${PUBLIC}/written`, 307),
      [`${PUBLIC}/written`]: () => new Response('written'),
    });
    const gate = publicGate();
    expect(await (await gate.fetch(`${PUBLIC}/read`, { method: 'GET' }, purpose)).text()).toBe('read');
    expect(await (await gate.fetch(`${PUBLIC}/write`, { method: 'POST', body: 'b' }, purpose)).text()).toBe(
      'written',
    );
    expect(network.at(-1)?.init?.body).toBe('b');
  });

  it('passes on only method, headers, body and signal, never dispatcher or other fetch options', async () => {
    stubNetwork({ [`${PUBLIC}/x`]: () => new Response('ok') });
    const gate = publicGate();
    const signal = new AbortController().signal;
    const init = {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'b',
      signal,
      dispatcher: { dispatch: () => true },
      keepalive: true,
      credentials: 'include',
      mode: 'no-cors',
      redirect: 'follow',
      duplex: 'half',
    } as RequestInit;
    await (await gate.fetch(`${PUBLIC}/x`, init, purpose)).text();
    const sent = network[0]?.init ?? {};
    expect(Object.keys(sent).sort()).toEqual(['body', 'headers', 'method', 'redirect', 'signal']);
    expect(sent).toMatchObject({ method: 'POST', body: 'b', signal, redirect: 'manual' });
  });

  it('records every hop it follows', async () => {
    stubNetwork({
      [`${PUBLIC}/a`]: redirectTo(`${API}/b`, 302),
      [`${API}/b`]: () => new Response('done'),
    });
    const gate = publicGate();
    await (await gate.fetch(`${PUBLIC}/a`, {}, purpose)).text();
    expect(gate.ledger().map((row) => [row.host, row.count, row.blocked])).toEqual(
      expect.arrayContaining([
        ['public.example.test', 1, 0],
        ['api.example.test', 1, 0],
      ]),
    );
  });

  it('pins localhost to 127.0.0.1 instead of resolving it', async () => {
    const port = (server.address() as AddressInfo).port;
    routes['/ok'] = (res) => res.end('fine');
    stubNetwork({});
    const gate = newGate();
    expect(await (await gate.fetch(`http://localhost:${port}/ok`, {}, purpose)).text()).toBe('fine');
    expect(network.map((n) => n.url)).toEqual([`http://127.0.0.1:${port}/ok`]);
  });
});

describe('gate.fetch with ownRulesOnly (WP 5.16 PR 2, plan §3.2)', () => {
  const ai: EgressPurpose = { applet: 'core', reason: 'ai', source: { kind: 'provider', id: 'ai:p1' } };
  const account: EgressPurpose = {
    applet: 'review',
    reason: 'codeHost',
    source: { kind: 'account', id: 'a1' },
  };
  const realFetch = globalThis.fetch;
  afterEach(() => vi.unstubAllGlobals());

  it('another owner’s rule for the host does not admit, and the refusal is recorded', async () => {
    const gate = newGate();
    gate.allow({ host: 'api.example.test', port: 443, protocol: 'https', purpose: account });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await expect(
      gate.fetch('https://api.example.test/v1/models', {}, ai, { ownRulesOnly: true }),
    ).rejects.toMatchObject({ code: 'EGRESS_DENIED', data: { host: 'api.example.test', port: 443 } });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(gate.ledger()).toEqual([
      expect.objectContaining({ host: 'api.example.test', source: ai.source, blocked: 1, count: 0 }),
    ]);
  });

  it('the owner’s own rule admits, and the hop is recorded', async () => {
    vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) =>
      String(input).startsWith('https://api.example.test/')
        ? Promise.resolve(new Response('[]'))
        : realFetch(input, init),
    );
    const gate = newGate();
    gate.allowFor(ai.source, [{ host: 'api.example.test', port: 443, protocol: 'https' }], {
      applet: 'core',
      reason: 'ai',
    });
    const response = await gate.fetch('https://api.example.test/v1/models', {}, ai, { ownRulesOnly: true });
    expect(await response.text()).toBe('[]');
    expect(gate.ledger()).toEqual([
      expect.objectContaining({ host: 'api.example.test', source: ai.source, count: 1, blocked: 0 }),
    ]);
  });

  it('loopback is refused without the owner’s rule, and admitted with it', async () => {
    routes['/v1/models'] = (res) => res.end('{"data":[]}');
    const gate = newGate();
    await expect(gate.fetch(`${base}/v1/models`, {}, ai, { ownRulesOnly: true })).rejects.toMatchObject({
      code: 'EGRESS_DENIED',
    });
    const port = (server.address() as AddressInfo).port;
    gate.allowFor(ai.source, [{ host: '127.0.0.1', port, protocol: 'https' }], {
      applet: 'core',
      reason: 'ai',
    });
    const response = await gate.fetch(`${base}/v1/models`, {}, ai, { ownRulesOnly: true });
    expect(await response.text()).toBe('{"data":[]}');
  });

  it('checks every hop it follows by the owner’s rules alone', async () => {
    const port = (server.address() as AddressInfo).port;
    routes['/a'] = redirect(`http://localhost:${port}/b`);
    routes['/b'] = (res) => res.end('arrived');
    const gate = newGate();
    gate.allowFor(ai.source, [{ host: '127.0.0.1', port, protocol: 'https' }], {
      applet: 'core',
      reason: 'ai',
    });
    await expect(gate.fetch(`${base}/a`, {}, ai, { ownRulesOnly: true })).rejects.toMatchObject({
      code: 'EGRESS_DENIED',
      data: { host: 'localhost', port },
    });
  });

  it('without options, fetch behaves as before: loopback and any owner’s rule admit', async () => {
    routes['/ok'] = (res) => res.end('fine');
    const gate = newGate();
    expect(await (await gate.fetch(`${base}/ok`, {}, ai)).text()).toBe('fine');
    expect(await (await gate.fetch(`${base}/ok`, {}, ai, {})).text()).toBe('fine');
    gate.allow({ host: 'updates.example.test', port: 443, protocol: 'https', purpose: account });
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('ok')));
    expect(await (await gate.fetch('https://updates.example.test/x', {}, ai)).text()).toBe('ok');
  });
});
