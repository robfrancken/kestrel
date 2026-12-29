import {
  CAPTURE_PATH_MAX,
  suiteError,
  type CaptureMode,
  type CaptureModeState,
  type CapturedRequest,
  type CapturedRequestPage,
  type CapturedRequestSummary,
  type CoreMethods,
} from '@suite/contracts';

import { appVisit, routerVisit, type VisitContext } from '../fixtures/capture';
import { uuidv7 } from './random';
import type { MockSiteFacts, MockState } from './state';

// capture.* in the mock (capture and snapshot design §8): the twin of WP 13.20d's service, without a router or PHP.
// A site's records start as the router's view of a short visit; turning `full` on restarts its PHP processes, and the
// pages reload with the app side on. Records live in memory only and go with their site.

const DEFAULT_LIMIT = 100;

interface SiteCapture {
  mode: CaptureMode | null; // null: the main site's choice for a branch site, else http
  records: CapturedRequest[]; // newest first
  dropped: number;
}

const stores = new WeakMap<MockState, Map<string, SiteCapture>>();

function captures(mock: MockState): Map<string, SiteCapture> {
  let store = stores.get(mock);
  if (!store) {
    store = new Map();
    stores.set(mock, store);
  }
  return store;
}

/** The site, or NOT_FOUND; a removed site's records go with it. */
function siteOf(mock: MockState, siteId: string): MockSiteFacts {
  const site = mock.siteFacts(siteId);
  if (site) return site;
  captures(mock).delete(siteId);
  throw suiteError('NOT_FOUND', `Site ${siteId} not found`);
}

function visit(mock: MockState, siteId: string, site: MockSiteFacts): VisitContext {
  const now = mock.now().getTime();
  return {
    siteId,
    host: `${site.slug}.localhost`,
    id: (at) => `r_${uuidv7(at, mock.rng).replaceAll('-', '')}`,
    at: (secondsAgo) => now - secondsAgo * 1000,
  };
}

/** The site's records, the router's view of a visit on first use. */
function captureOf(mock: MockState, siteId: string): SiteCapture {
  const site = siteOf(mock, siteId);
  let capture = captures(mock).get(siteId);
  if (!capture) {
    capture = { mode: null, records: routerVisit(visit(mock, siteId, site)), dropped: 0 };
    captures(mock).set(siteId, capture);
  }
  return capture;
}

function modeOf(mock: MockState, siteId: string): CaptureMode {
  const own = captureOf(mock, siteId).mode;
  if (own !== null) return own;
  const main = mock.siteFacts(siteId)?.mainSiteId;
  return main ? (captures(mock).get(main)?.mode ?? 'http') : 'http';
}

export function captureMode(mock: MockState, siteId: string): CaptureModeState {
  const site = siteOf(mock, siteId);
  const mode = modeOf(mock, siteId);
  return site.kind === 'laravel'
    ? { mode, appSupported: true, reason: null }
    : { mode, appSupported: false, reason: 'notLaravel' };
}

/**
 * A review window's visit to a site (WP 14.14b): the app's records of the window's requests, under the window's own
 * request ids, as capture holds them until it is cleared or its 24 hours pass. Those already held are left as they are.
 */
export function recordReviewVisit(
  mock: MockState,
  siteId: string,
  requests: readonly { requestId: string; method: string; path: string }[],
): void {
  const site = mock.siteFacts(siteId);
  if (!site) return;
  const capture = captureOf(mock, siteId);
  const visited = appVisit(visit(mock, siteId, site));
  for (const wanted of requests) {
    if (capture.records.some((record) => record.requestId === wanted.requestId)) continue;
    const record = visited.find(
      (each) => each.method === wanted.method && wanted.path.split('?')[0] === each.path.split('?')[0],
    );
    if (record) capture.records.unshift({ ...record, requestId: wanted.requestId });
  }
}

/** Sets the mode; `full` restarts the site's PHP processes, and its pages reload with the app side recording. */
export function setCaptureMode(mock: MockState, siteId: string, mode: CaptureMode): void {
  const state = captureMode(mock, siteId);
  if (mode === 'full' && !state.appSupported)
    throw suiteError('INVALID_INPUT', 'Only a Laravel site can record queries, logs and mail', {
      data: { reason: 'appUnsupported' },
    });
  const capture = captureOf(mock, siteId);
  capture.mode = mode;
  if (mode !== 'full' || state.mode === 'full') return;
  const site = siteOf(mock, siteId);
  const added = appVisit(visit(mock, siteId, site));
  capture.records.unshift(...added);
  mock.events.broadcast('capture.requests.added', { siteId, count: added.length, dropped: capture.dropped });
}

/** The list's path is the path as it was asked for, `/orders?page=2`, as the core lists it (hunt 7). */
const askedPath = (path: string, query: CapturedRequest['query']): string => {
  const search = query.map(({ key, value }) => `${key}=${value}`).join('&');
  return search === '' ? path : `${path}?${search}`.slice(0, CAPTURE_PATH_MAX);
};

const summaryOf = ({
  requestId,
  siteId,
  via,
  method,
  path,
  query,
  status,
  startedAt,
  ms,
  asset,
  app,
  counts,
}: CapturedRequest): CapturedRequestSummary => ({
  requestId,
  siteId,
  via,
  method,
  path: askedPath(path, query),
  status,
  startedAt,
  ms,
  asset,
  app,
  counts: { ...counts },
});

function matches(
  record: CapturedRequest,
  filter: CoreMethods['capture.requests.list']['params']['filter'],
): boolean {
  if ((filter?.hideAssets ?? true) && record.asset) return false;
  if (filter?.status !== undefined) {
    const failed = record.status !== null && record.status >= 400;
    if (failed !== (filter.status === 'error')) return false;
  }
  if (
    filter?.hasErrors &&
    record.exceptions.length === 0 &&
    !record.logs.some((log) => log.level === 'error')
  )
    return false;
  const text = filter?.text?.trim().toLowerCase();
  if (text) {
    const haystack = [record.method, record.path, record.route?.name ?? ''].join(' ').toLowerCase();
    if (!haystack.includes(text)) return false;
  }
  return true;
}

export function listCaptured(
  mock: MockState,
  params: CoreMethods['capture.requests.list']['params'],
): CapturedRequestPage {
  const capture = captureOf(mock, params.siteId);
  const since = params.since === undefined ? null : Date.parse(params.since);
  const until = params.until === undefined ? null : Date.parse(params.until);
  const found = capture.records.filter((record) => {
    const at = Date.parse(record.startedAt);
    return (
      (since === null || at >= since) && (until === null || at < until) && matches(record, params.filter)
    );
  });
  // The cursor is the last request id a page returned: a page goes on after it, whatever arrived since.
  const start = params.cursor === undefined ? 0 : found.findIndex((r) => r.requestId === params.cursor) + 1;
  if (start === 0 && params.cursor !== undefined) return { items: [], next: null, dropped: capture.dropped };
  const limit = params.limit ?? DEFAULT_LIMIT;
  const page = found.slice(start, start + limit);
  const more = start + limit < found.length;
  return {
    items: page.map(summaryOf),
    next: more ? (page.at(-1)?.requestId ?? null) : null,
    dropped: capture.dropped,
  };
}

/** The record, wherever it is; NOT_FOUND once it is cleared, expired or its site removed. */
export function capturedRequest(mock: MockState, requestId: string): CapturedRequest {
  for (const siteId of [...captures(mock).keys()]) {
    if (!mock.siteFacts(siteId)) {
      captures(mock).delete(siteId);
      continue;
    }
    const found = captures(mock)
      .get(siteId)
      ?.records.find((record) => record.requestId === requestId);
    if (found) return structuredClone(found);
  }
  throw suiteError('NOT_FOUND', 'That request is no longer recorded');
}

export function clearCaptured(mock: MockState, siteId: string): void {
  const capture = captureOf(mock, siteId);
  capture.records = [];
  capture.dropped = 0;
}

/** The file capture.export writes: `<path>/<slug>-requests-<time>.ndjson` (the mock writes nothing). */
export function exportCaptured(
  mock: MockState,
  requestIds: readonly string[],
  path: string,
): { file: string } {
  const [first] = requestIds.map((requestId) => capturedRequest(mock, requestId));
  const slug = (first && mock.siteFacts(first.siteId)?.slug) ?? 'site';
  const stamp = mock.now().toISOString().slice(0, 19).replaceAll(':', '-');
  return { file: `${path.replace(/[\\/]+$/, '')}/${slug}-requests-${stamp}.ndjson` };
}
