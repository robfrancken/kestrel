import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  CAPTURE_PATH_MAX,
  CAPTURE_REDACTED,
  CapturedRequestSchema,
  CapturedRequestSummarySchema,
} from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fitParts, joinRequest } from '#core/capture/join';
import type { AppPart, HttpPart } from '#core/capture/redact';
import { openCaptureStore, type CaptureStore } from '#core/capture/store';

// Capture and snapshot design §3.3 and §5.2–§5.3: one SQLite file per site, `capture/sites/<id>/capture.db` (0700
// folder, 0600 file). The router's record and the app's join by request id, in either order; the list is newest first,
// hides assets by default and filters by status, errors and text, a page at a time; retention deletes what is too
// old, then the oldest past the record and byte caps. One stored record stays under 2 MiB: bodies go first, then
// queries past the first 200.

let dir: string;
let store: CaptureStore;
const at = (second: number) => new Date(Date.UTC(2026, 9, 28, 10, 0, second)).toISOString();
const id = (n: number) => `r_0193a8f0c1d27abc8def${String(n).padStart(12, '0')}`;

const http = (n: number, patch: Partial<HttpPart> = {}): HttpPart => ({
  via: 'router',
  visitor: null,
  method: 'GET',
  path: `/page/${n}`,
  query: [],
  startedAt: at(n),
  ms: 5,
  status: 200,
  request: { headers: [['Accept', 'text/html']], body: null },
  response: {
    headers: [['Content-Type', 'text/html']],
    body: { type: 'text/html', bytes: 2, text: 'ok', truncated: false },
  },
  asset: false,
  bodyTruncated: false,
  ...patch,
});
const app = (n: number, patch: Partial<AppPart> = {}): AppPart => ({
  method: 'GET',
  path: `/page/${n}`,
  startedAt: at(n),
  ms: 4,
  status: 200,
  route: { name: 'page', uri: 'page/{n}' },
  queries: [{ sql: 'select 1', bindings: [], timeMs: 250, connection: 'mysql' }],
  logs: [{ level: 'error', message: 'boom', context: null, channel: 'stack', at: at(n) }],
  exceptions: [],
  mail: [],
  jobs: [],
  truncated: { queries: false, logs: false, exceptions: false, mail: false, jobs: false },
  ...patch,
});

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'suite-capture-store-'));
  store = openCaptureStore(path.join(dir, 'sites', 'site-1'), 'site-1');
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('the capture store', () => {
  it('keeps its file private, and joins the router’s record with the app’s in either order', () => {
    expect(statSync(path.join(dir, 'sites', 'site-1')).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(dir, 'sites', 'site-1', 'capture.db')).mode & 0o777).toBe(0o600);
    store.write([{ requestId: id(1), http: http(1) }]);
    store.write([{ requestId: id(1), app: app(1) }]);
    store.write([{ requestId: id(2), app: app(2) }]);
    store.write([{ requestId: id(2), http: http(2, { status: 500 }) }]);

    const first = store.get(id(1), 200)!;
    expect(CapturedRequestSchema.safeParse(first).success).toBe(true);
    expect(first).toMatchObject({
      requestId: id(1),
      siteId: 'site-1',
      via: 'router',
      app: true,
      status: 200,
      route: { name: 'page', uri: 'page/{n}' },
      counts: { queries: 1, slow: 1, logs: 1, errors: 0, mail: 0, jobs: 0 },
    });
    expect(store.get(id(2), 200)).toMatchObject({ via: 'router', app: true, status: 500 });
    expect(store.get(id(9), 200)).toBeNull();
  });

  it('lists newest first, hides assets by default, filters, and pages with a cursor', () => {
    store.write([
      { requestId: id(1), http: http(1) },
      { requestId: id(2), http: http(2, { asset: true, path: '/app.css' }) },
      { requestId: id(3), http: http(3, { status: 404 }) },
      { requestId: id(4), http: http(4), app: app(4) },
      { requestId: id(5), app: app(5, { path: '/queue-free', logs: [] }) },
    ]);
    const paths = (q: Parameters<CaptureStore['list']>[0]) =>
      store.list(q, 200).items.map((item) => item.path);

    expect(paths({})).toEqual(['/queue-free', '/page/4', '/page/3', '/page/1']);
    expect(paths({ filter: { hideAssets: false } })).toContain('/app.css');
    expect(paths({ filter: { status: 'error' } })).toEqual(['/page/3']);
    expect(paths({ filter: { hasErrors: true } })).toEqual(['/page/4']);
    expect(paths({ filter: { text: 'QUEUE' } })).toEqual(['/queue-free']);
    expect(paths({ since: at(3), until: at(4) })).toEqual(['/page/4', '/page/3']);
    const page = store.list({ limit: 2 }, 200);
    expect(page.items.map((item) => item.path)).toEqual(['/queue-free', '/page/4']);
    expect(store.list({ limit: 2, cursor: page.next! }, 200).items.map((item) => item.path)).toEqual([
      '/page/3',
      '/page/1',
    ]);
    expect(store.list({ cursor: 'not a cursor' }, 200).items).toEqual([]);
  });

  // Hunt 7: the list shows a request's path as it was asked for, `/?q=1`, each value as kept (a secret one redacted),
  // cut to the path's cap; the request itself keeps its path and its query apart.
  it('lists a path with its query, and keeps them apart in the request', () => {
    const query = [
      { key: 'q', value: '1' },
      { key: 'token', value: CAPTURE_REDACTED },
    ];
    store.write([
      { requestId: id(1), http: http(1, { path: '/', query }) },
      { requestId: id(2), http: http(2, { query: [{ key: 'long', value: 'x'.repeat(CAPTURE_PATH_MAX) }] }) },
    ]);
    const [long, first] = store.list({}, 200).items;
    expect(first?.path).toBe(`/?q=1&token=${CAPTURE_REDACTED}`);
    expect(long?.path).toHaveLength(CAPTURE_PATH_MAX);
    expect(CapturedRequestSummarySchema.safeParse(long).success).toBe(true);
    expect(store.get(id(1), 200)).toMatchObject({ path: '/', query });
  });

  it('deletes what is too old, then the oldest past the record cap, then past the byte cap', () => {
    store.write(Array.from({ length: 10 }, (_, n) => ({ requestId: id(n), http: http(n) })));

    expect(store.sweep({ before: Date.parse(at(2)), maxRecords: 100, maxBytes: 1e9 })).toBe(2);
    expect(store.sweep({ before: 0, maxRecords: 6, maxBytes: 1e9 })).toBe(2);
    expect(store.list({}, 200).items).toHaveLength(6);
    const one = store.bytes() / 6;
    store.sweep({ before: 0, maxRecords: 100, maxBytes: one * 3.5 });
    expect(store.list({}, 200).items.map((item) => item.path)).toEqual(['/page/9', '/page/8', '/page/7']);
  });

  it('clears its records and its dropped count, and keeps its mode and dropped count across a reopen', () => {
    store.write([{ requestId: id(1), http: http(1) }]);
    store.addDropped(3);
    store.setMeta('mode', 'full');
    store.close();
    store = openCaptureStore(path.join(dir, 'sites', 'site-1'), 'site-1');
    expect(store.dropped()).toBe(3);
    expect(store.meta('mode')).toBe('full');

    store.clear();

    expect(store.list({}, 200).items).toEqual([]);
    expect(store.dropped()).toBe(0);
    expect(store.meta('mode')).toBe('full');
  });
});

describe('the store’s file', () => {
  it('vacuums incrementally, and counts bytes, not characters', () => {
    store.write([{ requestId: id(1), http: http(1, { path: `/${'é'.repeat(100)}` }) }]);
    const plain = openCaptureStore(path.join(dir, 'sites', 'site-2'), 'site-2');
    plain.write([{ requestId: id(1), http: http(1, { path: `/${'e'.repeat(100)}` }) }]);

    expect(store.bytes() - plain.bytes()).toBe(100);
    expect(store.autoVacuum()).toBe('incremental');
    plain.close();
  });
});

describe('fitParts', () => {
  it('keeps one record under 2 MiB: the bodies go first, then the queries past the first 200', () => {
    const big = 'x'.repeat(1024 * 1024);
    const body = { type: 'text/plain', bytes: big.length, text: big, truncated: false };
    const heavy = http(1, {
      request: { headers: [], body },
      response: { headers: [], body: { ...body } },
    });
    const queries = Array.from({ length: 1000 }, () => ({
      sql: `select '${'y'.repeat(2048)}'`,
      bindings: [],
      timeMs: 1,
      connection: 'mysql',
    }));

    const fitted = fitParts(heavy, app(1, { queries }));

    expect(fitted.http!.request.body).toMatchObject({ text: null, truncated: true });
    expect(fitted.app!.queries).toHaveLength(200);
    expect(fitted.app!.truncated.queries).toBe(true);
    const joined = joinRequest('site-1', id(1), fitted.http, fitted.app, 200);
    expect(JSON.stringify(joined).length).toBeLessThan(2 * 1024 * 1024);
  });
});
