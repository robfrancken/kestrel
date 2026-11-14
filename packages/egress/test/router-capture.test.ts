import { createHash } from 'node:crypto';
import type http from 'node:http';

import { CAPTURE_REQUEST_ID_PATTERN } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { listenLoopbackHttp, type RouterListener, type RouterRoute } from '../src';
import {
  bodyTee,
  captureQueue,
  createCapture,
  newRequestId,
  type Capture,
  type CaptureBatch,
  type CaptureOptions,
  type CaptureSite,
  type RouterRecord,
} from '../src/router/capture';
import { listenShare } from '../src/share/listener';
import { keyCookieName } from '../src/share/key';
import { openUpgrade, PAGES, parseResponse, request, send, startSite, type Site } from './router-support';

// The router's capture (capture and snapshot design §3.1, §3.3, §4.2, §5.4, §6; WP 13.20b). For a site whose capture
// is on, each forwarded request gets an `X-Request-Id` set after the header filter (a client's never survives), sent
// back on the response too; its bodies are teed as they stream, the first 64 KiB referenced and the rest only counted;
// records go to the core in batches, and are shed over budget, never the forwarding. Off, the router forwards exactly
// as it did before. A share's listener records only with Record visitors. Real loopback sockets, each probe within 2 s.

const PROBE_MS = 2_000;
const KEY = '0123456789abcdef0123456789abcdef';

let site: Site;
let listener: RouterListener | null = null;
let plain: RouterListener | null = null;
let shareListener: { close(): Promise<void>; port: number } | null = null;
let capture: Capture | null = null;
let batches: CaptureBatch[] = [];
const routes = new Map<string, RouterRoute>();

/** The site answers by path: JSON echoing what it got, gzip, an image, or plain text. */
function handle(req: http.IncomingMessage, res: http.ServerResponse): void {
  const chunks: Buffer[] = [];
  req.on('data', (chunk: Buffer) => chunks.push(chunk));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    if (req.url === '/gz') {
      const zipped = Buffer.from('not really gzip, but labelled so');
      res.writeHead(200, {
        'Content-Type': 'text/html',
        'Content-Encoding': 'gzip',
        'Content-Length': zipped.length,
      });
      return void res.end(zipped);
    }
    if (req.url === '/app.css') {
      const css = 'body{color:red}';
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Content-Length': css.length });
      return void res.end(css);
    }
    if (req.url === '/logo.png') {
      const png = Buffer.alloc(2048, 7);
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length });
      return void res.end(png);
    }
    const answer = JSON.stringify({
      bytes: body.length,
      sha: createHash('sha256').update(body).digest('hex'),
    });
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(answer),
      'X-Request-Id': 'set-by-the-app',
    });
    res.end(answer);
  });
}

beforeEach(async () => {
  site = await startSite(handle);
  site.server.on('upgrade', (_req, socket: import('node:net').Socket) =>
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'),
  );
  routes.clear();
  routes.set('shop.localhost', { host: 'shop.localhost', port: site.port, link: null });
  batches = [];
});
afterEach(async () => {
  capture?.close();
  await Promise.all([listener?.close(), plain?.close(), shareListener?.close()]);
  listener = plain = shareListener = capture = null;
  await site.close();
});

function newCapture(options: Partial<CaptureOptions> = {}, ack = true): Capture {
  const made = createCapture({
    post: (batch) => {
      batches.push(batch);
      if (ack) made.acked(batch.seq);
    },
    flushMs: 20,
    ...options,
  });
  return made;
}

async function open(
  sites: CaptureSite[],
  options: Partial<CaptureOptions> = {},
  ack = true,
): Promise<number> {
  capture = newCapture(options, ack);
  capture.setSites(sites);
  listener = await listenLoopbackHttp(0, (host) => routes.get(host), PAGES, { capture });
  return listener.port;
}

const SHOP: CaptureSite = { siteId: 'site-shop', hosts: ['shop.localhost'], mode: 'http' };
const recorded = (): RouterRecord[] => batches.flatMap((batch) => batch.records);
async function records(count: number): Promise<RouterRecord[]> {
  await vi.waitFor(() => expect(recorded().length).toBeGreaterThanOrEqual(count), { timeout: PROBE_MS });
  return recorded();
}
const header = (headers: string[], name: string) =>
  headers.flatMap((value, index) =>
    index % 2 === 0 && value.toLowerCase() === name ? [headers[index + 1]] : [],
  );
const text = (bytes: Uint8Array | null | undefined) => (bytes ? Buffer.from(bytes).toString('utf8') : null);

describe('capture off', () => {
  it('forwards byte for byte as the router without capture does, and records nothing', async () => {
    const port = await open([{ ...SHOP, mode: 'off' }]);
    plain = await listenLoopbackHttp(0, (host) => routes.get(host), PAGES);
    const spoofed = ['X-Request-Id: from-the-client', 'X-Suite-Via: share-recorded'];
    const via = async (to: number) => {
      const answer = await send(to, request('/a?b=1', `shop.localhost:${to}`, spoofed));
      const seen = site.seen.at(-1)!;
      // The ports differ between the two routers, and the answers' Date may.
      const same = (value: string) => value.replaceAll(String(to), 'PORT');
      return {
        site: [seen.method, seen.url, ...seen.rawHeaders.map(same)],
        answer: same(answer).replace(/^Date: .*$/m, 'Date: -'),
      };
    };

    const [off, without] = [await via(port), await via(plain.port)];

    expect(off).toEqual(without);
    expect(header(off.site, 'x-request-id')).toEqual(['from-the-client']);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(recorded()).toEqual([]);
  });
});

describe('capture on', () => {
  it('sets its own X-Request-Id after the filter, both ways, one per request', async () => {
    const port = await open([SHOP]);
    const spoofed = ['X-Request-Id: from-the-client', 'x-request-id: twice', 'X-Suite-Via: share-recorded'];

    const first = parseResponse(await send(port, request('/one', `shop.localhost:${port}`, spoofed)));
    const second = parseResponse(await send(port, request('/two', `shop.localhost:${port}`)));

    const sent = site.seen.map((seen) => header(seen.rawHeaders, 'x-request-id'));
    expect(sent.every((ids) => ids.length === 1 && CAPTURE_REQUEST_ID_PATTERN.test(ids[0]!))).toBe(true);
    expect(header(site.seen[0]!.rawHeaders, 'x-suite-via')).toEqual([]);
    expect(first.headers.get('x-request-id')).toEqual(sent[0]);
    expect(second.headers.get('x-request-id')).toEqual(sent[1]);
    expect(sent[0]![0]! < sent[1]![0]!).toBe(true);
    const [a, b] = await records(2);
    expect([a!.requestId, b!.requestId]).toEqual([sent[0]![0], sent[1]![0]]);
    expect(a).toMatchObject({
      siteId: 'site-shop',
      host: 'shop.localhost',
      secure: false,
      via: 'router',
      visitor: null,
      method: 'GET',
      path: '/one',
      query: '',
      response: { status: 200 },
      asset: false,
      upgrade: false,
      complete: true,
    });
  });

  it('tees the bodies as they stream: the site gets every byte, the record the first 64 KiB and the size', async () => {
    const port = await open([SHOP]);
    const body = Buffer.alloc(200 * 1024);
    for (let index = 0; index < body.length; index += 1) body[index] = 97 + (index % 26);
    const head = request('/upload?x=1', `shop.localhost:${port}`, [
      'Content-Type: application/json',
      `Content-Length: ${body.length}`,
    ]);

    const answer = parseResponse(await send(port, Buffer.concat([Buffer.from(head, 'latin1'), body])));

    expect(JSON.parse(answer.body)).toEqual({
      bytes: body.length,
      sha: createHash('sha256').update(body).digest('hex'),
    });
    const [record] = await records(1);
    expect(record!.request.body).toMatchObject({
      type: 'application/json',
      bytes: body.length,
      truncated: true,
    });
    expect(Buffer.from(record!.request.body!.kept!).equals(body.subarray(0, 64 * 1024))).toBe(true);
    expect(text(record!.response!.body!.kept)).toBe(answer.body);
    expect(record!.response!.body!.truncated).toBe(false);
    expect(record).toMatchObject({ path: '/upload', query: 'x=1', bodyTruncated: true, dropped: null });
  });

  it('keeps no compressed or binary answer, marks assets, and records an upgrade once with no frames', async () => {
    const port = await open([SHOP]);

    await send(port, request('/gz', `shop.localhost:${port}`));
    await send(port, request('/logo.png', `shop.localhost:${port}`));
    const { socket } = await openUpgrade(
      port,
      request('/ws', `shop.localhost:${port}`, ['Upgrade: websocket', 'Connection: Upgrade']),
    );
    socket.destroy();

    const byPath = new Map((await records(3)).map((record) => [record.path, record]));
    expect(byPath.get('/gz')!.response!.body).toMatchObject({ encoding: 'gzip', kept: null });
    expect(byPath.get('/gz')!.response!.body!.bytes).toBeGreaterThan(0);
    expect(byPath.get('/logo.png')).toMatchObject({
      asset: true,
      response: { body: { bytes: 2048, kept: null } },
    });
    expect(byPath.get('/ws')).toMatchObject({ upgrade: true, response: { status: 101, body: null } });
  });

  it('never waits for the core: with no batch taken for 2 s, requests are answered and records counted as dropped', async () => {
    const port = await open([SHOP], { staleMs: 150 }, false);
    await send(port, request('/first', `shop.localhost:${port}`));
    await records(1);
    await new Promise((resolve) => setTimeout(resolve, 200));

    const answers = await Promise.all(
      Array.from({ length: 5 }, (_, n) => send(port, request(`/later-${n}`, `shop.localhost:${port}`))),
    );

    expect(answers.every((answer) => parseResponse(answer).status === 200)).toBe(true);
    capture!.acked(batches[0]!.seq);
    await vi.waitFor(() => expect(batches.length).toBe(2), { timeout: PROBE_MS });
    expect(batches[1]).toMatchObject({ records: [], dropped: { 'site-shop': 5 } });
  });
});

describe('the review of #362', () => {
  it('keeps no body of an asset answer, CSS and JavaScript included, so module requests never fill the budget', async () => {
    const port = await open([SHOP]);

    await send(port, request('/app.css', `shop.localhost:${port}`));

    const [record] = await records(1);
    expect(record).toMatchObject({ asset: true, response: { body: { type: 'text/css', kept: null } } });
  });

  it('keeps 64 KiB of a body when the core sends a body size that isn’t a number', async () => {
    const port = await open([]);
    capture!.setSites([SHOP], Number.NaN);
    const body = Buffer.alloc(100 * 1024, 'x');
    const head = request('/upload', `shop.localhost:${port}`, [
      'Content-Type: application/json',
      `Content-Length: ${body.length}`,
    ]);

    await send(port, Buffer.concat([Buffer.from(head, 'latin1'), body]));

    const [record] = await records(1);
    expect(record!.request.body!.kept!.length).toBe(64 * 1024);
  });

  it('reserves nothing for a chunk that comes after the body was done', () => {
    const queue = captureQueue({ post: () => undefined, maxBytes: 100, flushMs: 60_000 });
    const tee = bodyTee(queue, 64, true);
    tee.push(Buffer.alloc(10));
    tee.done('text/plain', undefined);

    tee.push(Buffer.alloc(50));

    expect(queue.reserve(100)).toBe(true);
    queue.close();
  });
});

describe('newRequestId', () => {
  it('makes `r_` and a UUIDv7, in the order they were made, many to one millisecond', () => {
    const ids = Array.from({ length: 5000 }, () => newRequestId(1_700_000_000_000));

    expect(ids.every((id) => CAPTURE_REQUEST_ID_PATTERN.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(ids);
  });
});

describe('the capture queue', () => {
  const record = (path: string, asset: boolean, bodyBytes: number): RouterRecord => ({
    requestId: `r_${path}`,
    siteId: 'site-shop',
    host: 'shop.localhost',
    secure: false,
    via: 'router',
    visitor: null,
    method: 'GET',
    path,
    query: '',
    startedAt: 0,
    upstreamMs: 1,
    ms: 2,
    request: { headers: [], body: null },
    response: {
      status: 200,
      headers: [],
      body: {
        type: 'text/html',
        encoding: null,
        bytes: bodyBytes,
        kept: new Uint8Array(bodyBytes),
        truncated: false,
      },
    },
    asset,
    upgrade: false,
    complete: true,
    bodyTruncated: false,
    dropped: null,
  });

  it('sheds asset bodies first, then every body, then asset records, then whole records', () => {
    const posted: CaptureBatch[] = [];
    const queue = captureQueue({
      post: (batch) => posted.push(batch),
      maxRecords: 3,
      maxBytes: 1000,
      flushMs: 60_000,
    });

    queue.add(record('/a.css', true, 400));
    queue.add(record('/p1', false, 400));
    queue.add(record('/p2', false, 400));
    expect(queue.pending().map((r) => [r.path, r.dropped])).toEqual([
      ['/a.css', 'bodies'],
      ['/p1', null],
      ['/p2', null],
    ]);
    queue.add(record('/p3', false, 0));
    queue.add(record('/p4', false, 0));
    queue.flush();
    queue.close();

    expect(posted).toHaveLength(1);
    expect(posted[0]!.records.map((r) => [r.path, r.dropped, r.response?.body?.kept ?? null])).toEqual([
      ['/p1', 'bodies', null],
      ['/p2', 'bodies', null],
      ['/p3', 'bodies', null],
    ]);
    expect(posted[0]!.dropped).toEqual({ 'site-shop': 2 });
  });

  it('posts at 100 records at once, and otherwise after the flush interval', () => {
    vi.useFakeTimers();
    try {
      const posted: CaptureBatch[] = [];
      const queue = captureQueue({ post: (batch) => posted.push(batch) });
      for (let n = 0; n < 100; n += 1) queue.add(record(`/n${n}`, false, 0));
      expect(posted.map((batch) => batch.records.length)).toEqual([100]);
      queue.acked(posted[0]!.seq);
      queue.add(record('/late', false, 0));
      expect(posted).toHaveLength(1);
      vi.advanceTimersByTime(250);
      expect(posted.map((batch) => batch.records.length)).toEqual([100, 1]);
      queue.close();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a share’s listener', () => {
  const route = (record: boolean) => ({
    id: 'share-1',
    bind: '127.0.0.1',
    target: site.port,
    shareSecret: KEY,
    proto: 'https' as const,
    expiresAt: Date.now() + 60_000,
    capture: record ? { siteId: 'site-shop' } : null,
  });
  const visit = async (port: number) =>
    send(
      port,
      request('/visit', `abc.trycloudflare.com`, [
        `Cookie: theme=dark; ${keyCookieName(port)}=${KEY}`,
        'X-Suite-Via: share-recorded',
        'X-Request-Id: from-the-visitor',
      ]),
    );

  it('records nothing without Record visitors, and tells the app the request came through a share', async () => {
    capture = newCapture();
    capture.setSites([SHOP]);
    shareListener = await listenShare(route(false), PAGES, () => undefined, capture);

    expect(parseResponse(await visit(shareListener.port)).status).toBe(200);

    const seen = site.seen.at(-1)!;
    expect(header(seen.rawHeaders, 'x-suite-via')).toEqual(['share']);
    expect(header(seen.rawHeaders, 'x-request-id')).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(recorded()).toEqual([]);
  });

  it('records a visitor with Record visitors, and never the share key', async () => {
    capture = newCapture();
    shareListener = await listenShare(route(true), PAGES, () => undefined, capture);

    await visit(shareListener.port);

    const seen = site.seen.at(-1)!;
    expect(header(seen.rawHeaders, 'x-suite-via')).toEqual(['share-recorded']);
    const [record] = await records(1);
    expect(record).toMatchObject({ siteId: 'site-shop', via: 'share', visitor: 'tunnel', path: '/visit' });
    expect(header(seen.rawHeaders, 'x-request-id')).toEqual([record!.requestId]);
    expect(JSON.stringify(record)).not.toContain(KEY);
  });
});
