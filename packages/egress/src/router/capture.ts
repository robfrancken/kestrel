import { randomFillSync } from 'node:crypto';
import type http from 'node:http';

import type { CaptureRecorder, CaptureTarget, RouterCapture } from './proxy';

// The router's capture (capture and snapshot design §3.1, §3.3, §4.2, §6; WP 13.20b): what each request to a site
// whose capture is on did, as the router saw it. The proxy core (proxy.ts) calls a recorder as the request streams; this
// file gives each request its `X-Request-Id`, keeps the first `bodyBytes` of each body by referencing the chunks that go
// by (never copying or holding more, and never pausing a stream), and hands finished records to the core in batches.
// Records stay in memory and reach the core unredacted: the core redacts each before it is stored (§5.1). Over budget
// (§6), capture is shed, never the forwarding: asset bodies first, then every body, then asset records, then whole
// records, each whole record counted per site as `dropped`. The router's worker runs this file: Node built-ins only.

/** A site's capture, from the core. `off` forwards its requests exactly as without capture. */
export interface CaptureSite {
  siteId: string;
  /** Its lowercased router names. */
  hosts: string[];
  mode: 'off' | 'http' | 'full';
}

/** A body as recorded: its whole size, and its first bytes when its type is kept (text, form, JSON, XML) and uncompressed. */
export interface RecordedBody {
  type: string | null;
  encoding: string | null;
  bytes: number;
  kept: Uint8Array | null;
  /** More was sent than was kept. */
  truncated: boolean;
}

/** One forwarded request (§3.1), raw: the core redacts it before it is stored. */
export interface RouterRecord {
  requestId: string;
  siteId: string;
  host: string;
  secure: boolean;
  via: 'router' | 'share';
  visitor: string | null;
  method: string;
  /** At most 2,048 characters; the query is the raw text after `?`, at most 8 KiB. */
  path: string;
  query: string;
  /** Epoch ms. */
  startedAt: number;
  /** To the answer's head, and in all; null when there was none. */
  upstreamMs: number | null;
  ms: number | null;
  request: { headers: [string, string][]; body: RecordedBody | null };
  response: { status: number; headers: [string, string][]; body: RecordedBody | null } | null;
  /** Images, fonts, CSS, JavaScript and video: hidden by default, and shed first. */
  asset: boolean;
  upgrade: boolean;
  /** False when the client or the site went away first. */
  complete: boolean;
  bodyTruncated: boolean;
  /** `bodies`: the router was busy, so the bodies weren't kept. */
  dropped: 'bodies' | null;
}

export interface CaptureBatch {
  seq: number;
  records: RouterRecord[];
  /** Whole records not kept since the last batch, by site. */
  dropped: Record<string, number>;
}

export interface QueueOptions {
  /** Sends a batch on, with the buffers it may transfer; the core says when it has taken it (acked). */
  post(batch: CaptureBatch, transfer: ArrayBuffer[]): void;
  flushMs?: number;
  /** A batch goes at once at this many records. */
  batchRecords?: number;
  /** Over any of these, capture is shed: records or bytes pending, or a batch the core hasn't taken for so long. */
  maxRecords?: number;
  maxBytes?: number;
  staleMs?: number;
  now?: () => number;
}

export interface CaptureOptions extends QueueOptions {
  /** How much of each body is kept (`capture.bodyKiB`; default 64 KiB). */
  bodyBytes?: number;
}

export interface Capture extends RouterCapture {
  /** Replaces every site's capture; `bodyBytes` too, when given. */
  setSites(sites: readonly CaptureSite[], bodyBytes?: number): void;
  /** The core took batch `seq`. */
  acked(seq: number): void;
  /** Sends what is pending and stops. */
  close(): void;
}

const BODY_BYTES = 64 * 1024;
const HEADERS_MAX = 100;
const HEADER_VALUE_MAX = 4 * 1024;
const PATH_MAX = 2048;
const QUERY_MAX = 8 * 1024;

const random = Buffer.alloc(11);
let lastMs = 0;
let sequence = 0;

/**
 * `r_` and a UUIDv7 without dashes (§3.3): its time to the millisecond, then the 12 bits after the version counting up
 * within one millisecond, so ids sort in the order they were made, and random bits after.
 */
export function newRequestId(now = Date.now()): string {
  randomFillSync(random);
  if (now > lastMs) {
    lastMs = now;
    sequence = random.readUInt16BE(0) & 0x7ff;
  } else if (++sequence > 0xfff) {
    lastMs += 1;
    sequence = 0;
  }
  const variant = ((random[2]! & 0x3) | 0x8).toString(16);
  const tail = random.toString('hex', 3).slice(0, 15);
  return `r_${lastMs.toString(16).padStart(12, '0')}7${sequence.toString(16).padStart(3, '0')}${variant}${tail}`;
}

const lower = (value: string | undefined) => (value ?? '').split(';')[0]!.trim().toLowerCase();
const TEXT = /^(?:text\/[\w.+-]+|application\/(?:[\w.-]+\+)?(?:json|xml))$/;
const FORM = /^(?:application\/x-www-form-urlencoded|multipart\/form-data)$/;
const ASSET = /^(?:image\/|font\/|video\/|text\/css$|(?:text|application)\/(?:x-)?javascript$)/;

/** The headers as pairs: at most 100, each value at most 4 KiB. */
function pairs(raw: readonly string[]): [string, string][] {
  const out: [string, string][] = [];
  for (let index = 0; index + 1 < raw.length && out.length < HEADERS_MAX; index += 2)
    out.push([raw[index]!, raw[index + 1]!.slice(0, HEADER_VALUE_MAX)]);
  return out;
}

function headerOf(raw: readonly string[], name: string): string | undefined {
  for (let index = 0; index + 1 < raw.length; index += 2)
    if (raw[index]!.toLowerCase() === name) return raw[index + 1];
  return undefined;
}

/** A body's first bytes, kept by reference while they stream, within the queue's budget. */
export function bodyTee(queue: CaptureQueue, limit: number, keep: boolean) {
  const chunks: Buffer[] = [];
  let kept = 0;
  let bytes = 0;
  let keeping = keep;
  let shed = false;
  /** Once done, a late chunk is neither counted nor kept: its budget would never be given back. */
  let finished = false;
  return {
    push(chunk: Buffer): void {
      if (finished) return;
      bytes += chunk.length;
      const room = limit - kept;
      if (!keeping || room <= 0) return;
      const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
      if (!queue.reserve(part.length)) {
        keeping = false;
        shed = true;
        return;
      }
      chunks.push(part);
      kept += part.length;
    },
    shed: () => shed,
    /** The body as recorded, null when nothing was sent; its kept bytes copied out once, and the budget given back. */
    done(type: string | undefined, encoding: string | undefined): RecordedBody | null {
      finished = true;
      queue.release(kept);
      if (bytes === 0) return null;
      let copy: Uint8Array | null = null;
      if (keeping) {
        copy = new Uint8Array(kept);
        let at = 0;
        for (const chunk of chunks) {
          copy.set(chunk, at);
          at += chunk.length;
        }
      }
      chunks.length = 0;
      return {
        type: type === undefined ? null : lower(type),
        encoding: encoding === undefined ? null : lower(encoding),
        bytes,
        kept: copy,
        truncated: keeping && bytes > kept,
      };
    },
  };
}

const uncompressed = (encoding: string | undefined) =>
  encoding === undefined || lower(encoding) === 'identity';

export type CaptureQueue = ReturnType<typeof captureQueue>;

const headerBytes = (headers: readonly [string, string][]) =>
  headers.reduce((sum, [name, value]) => sum + name.length + value.length, 0);

/** Near enough what a record holds: its kept bodies, headers and target. The core's queue counts by it too. */
export function recordBytes(record: RouterRecord): number {
  return (
    record.path.length +
    record.query.length +
    headerBytes(record.request.headers) +
    headerBytes(record.response?.headers ?? []) +
    (record.request.body?.kept?.length ?? 0) +
    (record.response?.body?.kept?.length ?? 0)
  );
}

/** Finished records on their way to the core, shed over budget (§6), posted every flushMs or at batchRecords. */
export function captureQueue(options: QueueOptions) {
  const now = options.now ?? Date.now;
  const batchRecords = options.batchRecords ?? 100;
  const maxRecords = options.maxRecords ?? 1000;
  const maxBytes = options.maxBytes ?? 32 * 1024 * 1024;
  const staleMs = options.staleMs ?? 2000;
  let pending: RouterRecord[] = [];
  let bytes = 0;
  /** Bytes kept by requests still streaming. */
  let held = 0;
  let dropped: Record<string, number> = {};
  let seq = 0;
  let awaiting: { seq: number; at: number } | null = null;

  const sizeOf = recordBytes;
  const over = () =>
    pending.length > maxRecords ||
    bytes + held > maxBytes ||
    (awaiting !== null && now() - awaiting.at >= staleMs);
  const count = (record: RouterRecord) => {
    dropped[record.siteId] = (dropped[record.siteId] ?? 0) + 1;
  };
  const stripBodies = (record: RouterRecord) => {
    for (const body of [record.request.body, record.response?.body])
      if (body?.kept != null) {
        bytes -= body.kept.length;
        body.kept = null;
        record.dropped = 'bodies';
      }
  };
  const shed = () => {
    for (const record of pending) if (record.asset) stripBodies(record);
    if (!over()) return;
    for (const record of pending) stripBodies(record);
    if (!over()) return;
    const assets = pending.filter((record) => record.asset);
    for (const record of assets) count(record);
    pending = pending.filter((record) => !record.asset);
    bytes = pending.reduce((sum, record) => sum + sizeOf(record), 0);
    if (!over()) return;
    const last = pending.pop();
    if (last !== undefined) {
      bytes -= sizeOf(last);
      count(last);
    }
  };

  function flush(): void {
    if (awaiting !== null || (pending.length === 0 && Object.keys(dropped).length === 0)) return;
    seq += 1;
    const batch: CaptureBatch = { seq, records: pending, dropped };
    const transfer: ArrayBuffer[] = [];
    for (const record of pending)
      for (const body of [record.request.body, record.response?.body])
        if (body?.kept != null) transfer.push(body.kept.buffer as ArrayBuffer);
    pending = [];
    bytes = 0;
    dropped = {};
    awaiting = { seq, at: now() };
    options.post(batch, transfer);
  }

  const timer = setInterval(flush, options.flushMs ?? 250);
  timer.unref?.();

  return {
    /** Whether capture is over budget now: a new request then keeps no body. */
    over,
    /** Room for `n` more body bytes in the budget, taken when there is. */
    reserve(n: number): boolean {
      if (bytes + held + n > maxBytes) return false;
      held += n;
      return true;
    },
    release(n: number): void {
      held -= n;
    },
    add(record: RouterRecord): void {
      pending.push(record);
      bytes += sizeOf(record);
      if (over()) shed();
      if (pending.length >= batchRecords) flush();
    },
    pending: (): readonly RouterRecord[] => pending,
    acked(done: number): void {
      if (awaiting?.seq === done) awaiting = null;
    },
    flush,
    close(): void {
      clearInterval(timer);
      awaiting = null;
      flush();
    },
  };
}

/** The router's capture: a recorder for each request to a site whose capture is on, and the queue to the core. */
export function createCapture(options: CaptureOptions): Capture {
  const queue = captureQueue(options);
  const now = options.now ?? Date.now;
  let bodyBytes = options.bodyBytes ?? BODY_BYTES;
  let sites = new Map<string, CaptureSite>();

  function begin(
    req: http.IncomingMessage,
    target: CaptureTarget,
    secure: boolean,
    upgrade: boolean,
  ): CaptureRecorder {
    const startedAt = now();
    const requestId = newRequestId(startedAt);
    const url = req.url ?? '/';
    const mark = url.indexOf('?');
    // Over budget already: this request keeps no body.
    const busy = queue.over();
    const requestType = req.headers['content-type'];
    const requestEncoding = req.headers['content-encoding'];
    const keepRequest =
      !upgrade &&
      !busy &&
      uncompressed(requestEncoding) &&
      (TEXT.test(lower(requestType)) || FORM.test(lower(requestType)));
    const requestBody = bodyTee(queue, bodyBytes, keepRequest);
    let responseBody: ReturnType<typeof bodyTee> | null = null;
    let response: { status: number; headers: string[] } | null = null;
    let requestHeaders: readonly string[] = [];
    let upstreamMs: number | null = null;
    let ended = false;

    return {
      requestId,
      request: (rawHeaders) => {
        requestHeaders = rawHeaders;
      },
      requestChunk: (chunk) => requestBody.push(chunk),
      response(status, rawHeaders) {
        upstreamMs = now() - startedAt;
        response = { status, headers: [...rawHeaders] };
        const type = lower(headerOf(rawHeaders, 'content-type'));
        // An asset's body is never kept: Vite's module requests would fill the budget first.
        const keep =
          !busy &&
          uncompressed(headerOf(rawHeaders, 'content-encoding')) &&
          TEXT.test(type) &&
          !ASSET.test(type);
        responseBody = bodyTee(queue, bodyBytes, keep);
      },
      responseChunk: (chunk) => responseBody?.push(chunk),
      end(complete) {
        if (ended) return;
        ended = true;
        const answer = response;
        const responseType = answer === null ? undefined : headerOf(answer.headers, 'content-type');
        const requestDone = requestBody.done(requestType, requestEncoding);
        const responseDone =
          responseBody?.done(
            responseType,
            answer === null ? undefined : headerOf(answer.headers, 'content-encoding'),
          ) ?? null;
        const shed = busy || requestBody.shed() || responseBody?.shed() === true;
        queue.add({
          requestId,
          siteId: target.siteId,
          host: lower(req.headers.host).replace(/:\d+$/, ''),
          secure,
          via: target.via,
          visitor: target.visitor,
          method: req.method ?? '',
          path: (mark === -1 ? url : url.slice(0, mark)).slice(0, PATH_MAX),
          query: mark === -1 ? '' : url.slice(mark + 1, mark + 1 + QUERY_MAX),
          startedAt,
          upstreamMs,
          ms: now() - startedAt,
          request: { headers: pairs(requestHeaders), body: requestDone },
          response:
            answer === null
              ? null
              : { status: answer.status, headers: pairs(answer.headers), body: responseDone },
          asset: ASSET.test(lower(responseType)),
          upgrade,
          complete,
          bodyTruncated: requestDone?.truncated === true || responseDone?.truncated === true,
          dropped: shed && (requestDone !== null || responseDone !== null) ? 'bodies' : null,
        });
      },
    };
  }

  return {
    targetFor(host) {
      const site = sites.get(host.toLowerCase());
      return site === undefined || site.mode === 'off'
        ? null
        : { siteId: site.siteId, via: 'router', visitor: null };
    },
    begin,
    setSites(next, bytes) {
      sites = new Map(next.flatMap((site) => site.hosts.map((host) => [host.toLowerCase(), site] as const)));
      if (bytes !== undefined)
        bodyBytes = Number.isFinite(bytes) ? Math.max(0, Math.min(bytes, 1024 * 1024)) : BODY_BYTES;
    },
    acked: (seq) => queue.acked(seq),
    close: () => queue.close(),
  };
}
