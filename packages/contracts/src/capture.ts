import { z } from 'zod';

import { CodeTraceFrameSchema, type CodeTraceFrame } from '#contracts/applets/code/values';
import { event, method, VoidResult } from './catalog';
import { LocalAbsolutePathSchema } from './paths';
import { QueryFactsSchema, type QueryFacts } from './query-facts';
import { utf8Text } from './text';

// Capture and snapshot design §3, §4.5, §5 and §8 (2.34.0): what a site's requests did, recorded locally. The router
// records each request it forwards (the HTTP side); with `full`, {brand}'s recorder in the site's PHP processes adds
// what the app did (the app side): queries, logs, exceptions, mail and jobs. The core redacts every record before it
// is stored, exported or shown (§5.1): headers in CAPTURE_REDACTED_HEADERS, secret-looking keys and the site's own
// `.env` secrets read as CAPTURE_REDACTED. A shared namespace; the core implements it in WP 13.20d.
//
// Errors: NOT_FOUND for an unknown site, and for a request id that is unknown or expired (the id is local: a link
// from another machine finds nothing). INVALID_INPUT `appUnsupported` (capture.mode.set to `full` for a site whose
// app side can't record, CaptureModeState.reason says why) and `notChosen` (capture.export into a folder the user
// didn't choose in main's folder dialog).

/**
 * `off`: nothing recorded. `http` (the default for every site {brand} routes): the router's records. `full`: those and
 * the app's, which restarts the site's PHP processes with the recorder.
 */
export const CAPTURE_MODES = ['off', 'http', 'full'] as const;
export type CaptureMode = (typeof CAPTURE_MODES)[number];

/** Why a site's app side can't record (§4.3–§4.4): it gets the router's records only. */
export const CAPTURE_APP_UNSUPPORTED_REASONS = [
  'notLaravel',
  'laravelVersion', // older than Laravel 10
  'longRunning', // Octane, Swoole, RoadRunner or FrankenPHP's worker mode
  'notRunHere', // the site's PHP doesn't run in a process {brand} starts (a container, say)
] as const;
export type CaptureAppUnsupportedReason = (typeof CAPTURE_APP_UNSUPPORTED_REASONS)[number];

export const CAPTURE_INPUT_REASONS = ['appUnsupported', 'notChosen'] as const;

/** What a redacted value reads (§5.1). */
export const CAPTURE_REDACTED = '[redacted]';
/** Headers whose values are never kept, lowercase; any header whose name is secret-looking is redacted too. */
export const CAPTURE_REDACTED_HEADERS = [
  'cookie',
  'set-cookie',
  'authorization',
  'proxy-authorization',
] as const;

const UUID_V7_HEX = '[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}';
/** The router's request id (§3.3): `r_` and a UUIDv7 without dashes, 34 characters. */
export const CAPTURE_REQUEST_ID_PATTERN = new RegExp(`^r_${UUID_V7_HEX}$`);
/** A captured request's id: the router's, or `a_` and a UUIDv7 the app's recorder made when no router id came. */
export const CAPTURED_REQUEST_ID_PATTERN = new RegExp(`^[ra]_${UUID_V7_HEX}$`);

/** Most items capture.requests.list returns at once, and requests capture.export takes. */
export const CAPTURE_PAGE_MAX = 200;
/** §3.1 and §3.2: the caps of one record. */
export const CAPTURE_HEADERS_MAX = 100;
export const CAPTURE_HEADER_VALUE_MAX_BYTES = 4 * 1024;
export const CAPTURE_PATH_MAX = 2048;
/** The most `capture.bodyKiB` keeps of a body. */
export const CAPTURE_BODY_MAX_BYTES = 1024 * 1024;
export const CAPTURE_QUERIES_MAX = 1000;
export const CAPTURE_SQL_MAX_BYTES = 64 * 1024;
/** Bindings per query: past it the recorder cuts them and marks the query `altered`. */
export const CAPTURE_BINDINGS_MAX = 1000;
/** The code loader's cut of a string binding (`stringBytes`): never more characters than that many bytes. */
export const CAPTURE_BINDING_MAX_LENGTH = 10_240;
export const CAPTURE_LOGS_MAX = 500;
export const CAPTURE_EXCEPTIONS_MAX = 20;
export const CAPTURE_TRACE_MAX = 50;
export const CAPTURE_MAIL_MAX = 50;
export const CAPTURE_ADDRESSES_MAX = 50;
export const CAPTURE_JOBS_MAX = 100;
/** A log message or context, or an exception's message. */
export const CAPTURE_TEXT_MAX_BYTES = 4 * 1024;
/** A mail's text or HTML body. */
export const CAPTURE_MAIL_BODY_MAX_BYTES = 64 * 1024;

/** PSR-3's levels, which Laravel logs at. */
export const CAPTURE_LOG_LEVELS = [
  'emergency',
  'alert',
  'critical',
  'error',
  'warning',
  'notice',
  'info',
  'debug',
] as const;

export interface CaptureModeState {
  mode: CaptureMode;
  appSupported: boolean;
  reason: CaptureAppUnsupportedReason | null; // set exactly when appSupported is false
}

export interface CapturedRequestSummary {
  requestId: string;
  siteId: string;
  via: 'router' | 'share' | 'app'; // `app`: the app's record alone, with no HTTP side
  method: string;
  path: string;
  status: number | null;
  startedAt: string;
  ms: number | null;
  asset: boolean; // images, fonts, CSS, JavaScript and video: hidden by default
  app: boolean; // the app side recorded it
  // `slow`: queries at or past code.lens.slowQueryMs; `errors`: exceptions.
  counts: { queries: number; slow: number; logs: number; errors: number; mail: number; jobs: number };
}

/** A body as kept (§5.2): text, HTML, JSON and XML only; `text` null for a binary or compressed one. */
export interface CapturedBody {
  type: string;
  bytes: number; // its whole size, as sent
  text: string | null;
  truncated: boolean;
}

/** A query as the code run's `query` event carries it (§7). */
export type CapturedQuery = QueryFacts;

export interface CapturedLog {
  level: (typeof CAPTURE_LOG_LEVELS)[number];
  message: string;
  context: string | null; // redacted JSON, as text
  channel: string | null;
  at: string;
}

export interface CapturedException {
  class: string;
  message: string;
  file: string | null;
  line: number | null;
  trace: CodeTraceFrame[]; // app frames first, as the code loader reports them
}

export interface CapturedMail {
  mailer: string;
  subject: string | null;
  from: string[];
  to: string[];
  cc: string[];
  bcc: string[];
  text: string | null;
  html: string | null; // its source: never rendered
  attachments: { name: string; type: string; size: number }[];
}

export interface CapturedJob {
  job: string; // the class
  queue: string | null;
  connection: string | null;
  delay: number | null; // seconds
  payloadBytes: number | null; // never the payload
  at: string;
}

export interface CapturedRequest extends CapturedRequestSummary {
  visitor: string | null; // §5.4: a share's visitor (the LAN peer's address, or 'tunnel'); null otherwise
  query: { key: string; value: string }[];
  request: { headers: [string, string][]; body: CapturedBody | null };
  response: { headers: [string, string][]; body: CapturedBody | null } | null;
  route: { name: string | null; uri: string } | null;
  queries: CapturedQuery[];
  logs: CapturedLog[];
  exceptions: CapturedException[];
  mail: CapturedMail[];
  jobs: CapturedJob[];
  approximate: boolean; // logs joined by time, not recorded with the request (§4.4)
  truncated: { body: boolean; queries: boolean; logs: boolean };
}

export interface CapturedRequestPage {
  items: CapturedRequestSummary[]; // newest first
  next: string | null; // the cursor of the next page
  dropped: number; // records the router didn't keep for this site since its last clear (§6)
}

const NEVER_KEPT: ReadonlySet<string> = new Set(CAPTURE_REDACTED_HEADERS);
const name = (max: number) => z.string().min(1).max(max);
const count = z.number().int().nonnegative();
const timestamp = z.string().max(64);
const text = (maxBytes: number, what: string) => utf8Text(maxBytes, what);
const siteId = name(64);
const requestId = z.string().regex(CAPTURED_REQUEST_ID_PATTERN);
const headers = z
  .array(z.tuple([name(256), text(CAPTURE_HEADER_VALUE_MAX_BYTES, 'A header value')]))
  .max(CAPTURE_HEADERS_MAX);
const addresses = z.array(z.string().max(320)).max(CAPTURE_ADDRESSES_MAX);

export const CaptureModeSchema = z.enum(CAPTURE_MODES);
export const CaptureAppUnsupportedReasonSchema = z.enum(CAPTURE_APP_UNSUPPORTED_REASONS);

export const CaptureModeStateSchema = z.object({
  mode: CaptureModeSchema,
  appSupported: z.boolean(),
  reason: CaptureAppUnsupportedReasonSchema.nullable(),
});

export const CapturedRequestSummarySchema = z.object({
  requestId,
  siteId,
  via: z.enum(['router', 'share', 'app']),
  method: name(32),
  path: z.string().max(CAPTURE_PATH_MAX),
  status: z.number().int().min(100).max(599).nullable(),
  startedAt: timestamp,
  ms: z.number().nonnegative().nullable(),
  asset: z.boolean(),
  app: z.boolean(),
  counts: z.object({
    queries: count,
    slow: count,
    logs: count,
    errors: count,
    mail: count,
    jobs: count,
  }),
});

export const CapturedBodySchema = z.object({
  type: z.string().max(256),
  bytes: count,
  text: text(CAPTURE_BODY_MAX_BYTES, 'A body').nullable(),
  truncated: z.boolean(),
});

/** QueryFactsSchema with capture's bounds (§3.2): the same keys, so the lens reads both. */
export const CapturedQuerySchema = QueryFactsSchema.extend({
  sql: text(CAPTURE_SQL_MAX_BYTES, 'A query’s SQL'),
  bindings: z
    .array(z.union([z.string().max(CAPTURE_BINDING_MAX_LENGTH), z.number(), z.boolean(), z.null()]))
    .max(CAPTURE_BINDINGS_MAX),
  connection: z.string().max(256),
  origin: z
    .object({ file: z.string().max(4096), line: z.number().int().min(1) })
    .nullable()
    .optional(),
  driver: z.string().max(64).optional(),
  database: z.string().max(256).nullable().optional(),
});

export const CapturedLogSchema = z.object({
  level: z.enum(CAPTURE_LOG_LEVELS),
  message: text(CAPTURE_TEXT_MAX_BYTES, 'A log message'),
  context: text(CAPTURE_TEXT_MAX_BYTES, 'A log context').nullable(),
  channel: z.string().max(256).nullable(),
  at: timestamp,
});

export const CapturedExceptionSchema = z.object({
  class: name(512),
  message: text(CAPTURE_TEXT_MAX_BYTES, 'An exception message'),
  file: z.string().max(4096).nullable(),
  line: z.number().int().nullable(),
  trace: z.array(CodeTraceFrameSchema).max(CAPTURE_TRACE_MAX),
});

export const CapturedMailSchema = z.object({
  mailer: z.string().max(64),
  subject: z.string().max(998).nullable(),
  from: addresses,
  to: addresses,
  cc: addresses,
  bcc: addresses,
  text: text(CAPTURE_MAIL_BODY_MAX_BYTES, 'A mail’s text').nullable(),
  html: text(CAPTURE_MAIL_BODY_MAX_BYTES, 'A mail’s HTML').nullable(),
  attachments: z
    .array(z.object({ name: z.string().max(256), type: z.string().max(256), size: count }))
    .max(CAPTURE_ADDRESSES_MAX),
});

export const CapturedJobSchema = z.object({
  job: name(512),
  queue: z.string().max(256).nullable(),
  connection: z.string().max(256).nullable(),
  delay: z.number().nonnegative().nullable(),
  payloadBytes: count.nullable(),
  at: timestamp,
});

export const CapturedRequestSchema = CapturedRequestSummarySchema.extend({
  visitor: z.string().max(64).nullable(),
  query: z
    .array(
      z.object({
        key: text(CAPTURE_HEADER_VALUE_MAX_BYTES, 'A query key'),
        value: text(CAPTURE_HEADER_VALUE_MAX_BYTES, 'A query value'),
      }),
    )
    .max(CAPTURE_HEADERS_MAX),
  request: z.object({ headers, body: CapturedBodySchema.nullable() }),
  response: z.object({ headers, body: CapturedBodySchema.nullable() }).nullable(),
  route: z.object({ name: z.string().max(256).nullable(), uri: z.string().max(CAPTURE_PATH_MAX) }).nullable(),
  queries: z.array(CapturedQuerySchema).max(CAPTURE_QUERIES_MAX),
  logs: z.array(CapturedLogSchema).max(CAPTURE_LOGS_MAX),
  exceptions: z.array(CapturedExceptionSchema).max(CAPTURE_EXCEPTIONS_MAX),
  mail: z.array(CapturedMailSchema).max(CAPTURE_MAIL_MAX),
  jobs: z.array(CapturedJobSchema).max(CAPTURE_JOBS_MAX),
  approximate: z.boolean(),
  truncated: z.object({ body: z.boolean(), queries: z.boolean(), logs: z.boolean() }),
}).refine(
  // Review of #352: fails closed. A record whose cookie or authorization reached it unredacted is never a result.
  (record) =>
    [...record.request.headers, ...(record.response?.headers ?? [])].every(
      ([name, value]) => !NEVER_KEPT.has(name.toLowerCase()) || value === CAPTURE_REDACTED,
    ),
  'Cookie, Set-Cookie and authorization headers are kept only as [redacted]',
);

export const CapturedRequestPageSchema = z.object({
  items: z.array(CapturedRequestSummarySchema).max(CAPTURE_PAGE_MAX),
  next: z.string().max(256).nullable(),
  dropped: count,
});

const instant = z.iso.datetime({ offset: true });

export const CAPTURE_METHODS = {
  // A site's records, newest first, within [since, until). `text` matches the method, path and route; `status` 'error'
  // is 4xx and 5xx; `hasErrors` an exception or an error log. An absent filter hides assets, as hideAssets does.
  'capture.requests.list': method(
    z.strictObject({
      siteId,
      since: instant.optional(),
      until: instant.optional(),
      filter: z
        .strictObject({
          text: z.string().max(256).optional(),
          status: z.enum(['error', 'ok']).optional(),
          hasErrors: z.boolean().optional(),
          hideAssets: z.boolean().default(true),
        })
        .optional(),
      cursor: z.string().min(1).max(256).optional(),
      limit: z.number().int().min(1).max(CAPTURE_PAGE_MAX).optional(),
    }),
    CapturedRequestPageSchema,
    '13.20',
  ),
  'capture.requests.get': method(z.strictObject({ requestId }), CapturedRequestSchema, '13.20'),
  // Deletes the site's records and resets its `dropped` count.
  'capture.requests.clear': method(z.strictObject({ siteId }), VoidResult, '13.20'),
  'capture.mode.get': method(z.strictObject({ siteId }), CaptureModeStateSchema, '13.20'),
  // Stored with the site, never in the project file. Moving the app side on or off restarts the site's running PHP
  // processes. `full` comes only from the inspector's "Record queries, logs and mail" press, which first says that
  // {brand}'s recorder runs inside the site's PHP processes and that nothing in the project changes (§4.5):
  // `explained` records that it did.
  'capture.mode.set': method(
    z.discriminatedUnion('mode', [
      z.strictObject({ siteId, mode: z.literal('off') }),
      z.strictObject({ siteId, mode: z.literal('http') }),
      z.strictObject({ siteId, mode: z.literal('full'), explained: z.literal(true) }),
    ]),
    VoidResult,
    '13.20',
  ),
  // One NDJSON file of the records, redacted as stored, written into `path`: a folder the user chose in main's folder
  // dialog. Returns the file's path.
  'capture.export': method(
    z.strictObject({
      requestIds: z.array(requestId).min(1).max(CAPTURE_PAGE_MAX),
      path: LocalAbsolutePathSchema.max(4096),
    }),
    z.object({ file: z.string().max(4096) }),
    '13.20',
  ),
} as const;

export const CAPTURE_EVENTS = {
  // At most four a second per site, so the inspector's list follows.
  'capture.requests.added': event(z.object({ siteId, count, dropped: count }), 'broadcast'),
} as const;
