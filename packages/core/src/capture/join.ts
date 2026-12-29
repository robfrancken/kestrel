import { CAPTURE_PATH_MAX, type CapturedRequest, type CapturedRequestSummary } from '@suite/contracts';

import type { AppPart, HttpPart } from './redact';

// Capture and snapshot design §3.3 and §5.2: a request is its router record and its app record, joined by request id
// within one site (each site has its own store). Either may be missing: an app record alone has no HTTP side (`via:
// 'app'`), a router record alone means the app recorded nothing. One stored record stays under 2 MiB.

const RECORD_MAX_BYTES = 2 * 1024 * 1024;
const QUERIES_KEPT = 200;
const ERROR_LEVELS: ReadonlySet<string> = new Set(['emergency', 'alert', 'critical', 'error']);

/** Whether the app recorded an exception or a log at error level or above. */
export const hasErrors = (app: AppPart | null): boolean =>
  app !== null && (app.exceptions.length > 0 || app.logs.some((log) => ERROR_LEVELS.has(log.level)));

/** The two parts as one request; `slowMs` is code.lens.slowQueryMs. At least one part is there. */
export function joinRequest(
  siteId: string,
  requestId: string,
  http: HttpPart | null,
  app: AppPart | null,
  slowMs: number,
): CapturedRequest {
  const base = (http ?? app)!;
  const queries = app?.queries ?? [];
  return {
    requestId,
    siteId,
    via: http?.via ?? 'app',
    method: base.method,
    path: base.path,
    status: http?.response ? http.status : (app?.status ?? http?.status ?? null),
    startedAt: base.startedAt,
    ms: http?.ms ?? app?.ms ?? null,
    asset: http?.asset ?? false,
    app: app !== null,
    counts: {
      queries: queries.length,
      slow: queries.filter((query) => query.timeMs >= slowMs).length,
      logs: app?.logs.length ?? 0,
      errors: app?.exceptions.length ?? 0,
      mail: app?.mail.length ?? 0,
      jobs: app?.jobs.length ?? 0,
    },
    visitor: http?.visitor ?? null,
    query: http?.query ?? [],
    request: http?.request ?? { headers: [], body: null },
    response: http?.response ?? null,
    route: app?.route ?? null,
    queries,
    logs: app?.logs ?? [],
    exceptions: app?.exceptions ?? [],
    mail: app?.mail ?? [],
    jobs: app?.jobs ?? [],
    approximate: false,
    truncated: {
      body: http?.bodyTruncated ?? false,
      queries: app?.truncated.queries ?? false,
      logs: app?.truncated.logs ?? false,
    },
  };
}

/**
 * The request in the list: its path as it was asked for (hunt 7), `/search?q=1`, each value as kept (a secret one
 * redacted), cut to the path's cap. The request itself keeps its path and its query apart.
 */
export function summaryOf(request: CapturedRequest): CapturedRequestSummary {
  const { requestId, siteId, via, method, path, query, status, startedAt, ms, asset, app, counts } = request;
  const search = query.map(({ key, value }) => `${key}=${value}`).join('&');
  const asked = search === '' ? path : `${path}?${search}`.slice(0, CAPTURE_PATH_MAX);
  return { requestId, siteId, via, method, path: asked, status, startedAt, ms, asset, app, counts };
}

const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value) ?? '');

/** The parts, cut to fit one record under 2 MiB (§5.2): the bodies go first, then the queries past the first 200. */
export function fitParts(
  http: HttpPart | null,
  app: AppPart | null,
): { http: HttpPart | null; app: AppPart | null } {
  if (bytesOf([http, app]) <= RECORD_MAX_BYTES) return { http, app };
  const noText = <B extends { text: string | null; truncated: boolean } | null>(body: B): B =>
    body === null ? body : { ...body, text: null, truncated: true };
  const lighter =
    http === null
      ? null
      : {
          ...http,
          bodyTruncated: true,
          request: { ...http.request, body: noText(http.request.body) },
          response: http.response === null ? null : { ...http.response, body: noText(http.response.body) },
        };
  if (app === null || bytesOf([lighter, app]) <= RECORD_MAX_BYTES) return { http: lighter, app };
  return {
    http: lighter,
    app: {
      ...app,
      queries: app.queries.slice(0, QUERIES_KEPT),
      truncated: { ...app.truncated, queries: true },
    },
  };
}
