import {
  CAPTURE_LIMITS,
  type CaptureConsoleEntry,
  type CaptureRequest,
  type ReviewCaptureSummary,
} from '@suite/contracts';

import { redactSecretShapes } from '#core/util/redact';
import { cut } from '../text';

// Review Phase 3 plan §3.1.6 and review focus 3 (PR 8): what a capture keeps of what the review window's page did.
// Main's buffers are bounded already (the contract's schemas); here the page's data loses what could be a secret: a
// URL keeps its scheme, host, port and path, with each query value elided, no fragment and no user name, and a path
// segment, `;` parameter or query key that could be a secret (a reset token in the path, a JWT as the query) elided
// too; console text and error messages lose anything shaped like a secret. Then the newest 500 console entries and
// 500 requests are kept, in at most 512 KiB of JSON, and what is left out is counted.

/** At most this much JSON is kept per capture. */
export const CAPTURE_BYTES_MAX = 512 * 1024;
/** A query keeps at most this many keys. */
const QUERY_KEYS_MAX = 50;
/** A query key longer than this is no name. */
const KEY_MAX = 64;
/** A path segment or a query key this long, of base64 or hex alone once decoded, is opaque: a token, a hash. */
const OPAQUE_SEGMENT = /^[A-Za-z0-9_+/=-]{24,}$/;
const ELIDED = '…';

/**
 * Whether a path segment or a query key could be a secret (security review of #365): decoded, it is opaque, longer
 * than KEY_MAX, or holds something redactSecretShapes replaces (a JWT, `password=…`).
 */
function secretPart(part: string): boolean {
  let decoded = part;
  try {
    decoded = decodeURIComponent(part);
  } catch {
    // A stray `%`: judged as written.
  }
  return OPAQUE_SEGMENT.test(decoded) || decoded.length > KEY_MAX || redactSecretShapes(decoded) !== decoded;
}

/** A path segment as kept: `…` when it could be a secret; its `;name=value` parameters with their values elided. */
function keptSegment(segment: string): string {
  const [head = '', ...parameters] = segment.split(';');
  return [
    secretPart(head) ? ELIDED : head,
    ...parameters.map((parameter) => {
      const name = parameter.split('=')[0]!;
      return `${secretPart(name) ? ELIDED : name}${parameter.includes('=') ? `=${ELIDED}` : ''}`;
    }),
  ].join(';');
}

/**
 * `url` as a capture keeps it: http(s) with its scheme, host, port and path, each query value `…`, no fragment and no
 * user name, and any segment, `;` parameter or query key that could be a secret `…` too; any other scheme as
 * `scheme:…`; '' for what isn't a URL.
 */
export function elideUrl(url: string): string {
  const parsed = URL.parse(url);
  if (parsed === null) return '';
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return `${parsed.protocol}${ELIDED}`;
  const path = parsed.pathname.split('/').map(keptSegment).join('/');
  const keys = [...parsed.searchParams.keys()]
    .slice(0, QUERY_KEYS_MAX)
    .map((key) => (secretPart(key) ? ELIDED : encodeURIComponent(key)));
  const query = keys.length === 0 ? '' : `?${keys.map((key) => `${key}=${ELIDED}`).join('&')}`;
  return cut(`${parsed.protocol}//${parsed.host}${path}${query}`, CAPTURE_LIMITS.url);
}

export interface RedactedCapture {
  url: string;
  console: CaptureConsoleEntry[];
  network: CaptureRequest[];
  dropped: { console: number; network: number };
  counts: ReviewCaptureSummary['counts'];
  /** The kept console and network as JSON, in bytes: what counts toward the evidence total. */
  bytes: number;
}

const redactEntry = (entry: CaptureConsoleEntry): CaptureConsoleEntry => ({
  level: entry.level,
  text: cut(redactSecretShapes(entry.text), CAPTURE_LIMITS.text),
  source: entry.source === null ? null : { url: elideUrl(entry.source.url), line: entry.source.line },
  at: entry.at,
});

const redactRequest = (request: CaptureRequest): CaptureRequest => ({
  ...request,
  url: elideUrl(request.url),
  failed: request.failed === null ? null : cut(redactSecretShapes(request.failed), CAPTURE_LIMITS.failed),
});

const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8');

/** Main's capture, redacted and capped, with its counts. */
export function redactCapture(capture: {
  url: string;
  console: readonly CaptureConsoleEntry[];
  network: readonly CaptureRequest[];
  dropped: { console: number; network: number };
}): RedactedCapture {
  // The newest are kept: what the tester just did.
  const console = capture.console.slice(-CAPTURE_LIMITS.consoleEntries).map(redactEntry);
  const network = capture.network.slice(-CAPTURE_LIMITS.requests).map(redactRequest);
  // Over the byte cap, the oldest go first, console and network in turn.
  let bytes = jsonBytes({ console, network });
  while (bytes > CAPTURE_BYTES_MAX && (console.length > 0 || network.length > 0)) {
    const from = console.length >= network.length ? console : network;
    bytes -= jsonBytes(from.shift()) + 1;
  }
  bytes = jsonBytes({ console, network });
  return {
    url: elideUrl(capture.url),
    console,
    network,
    dropped: {
      console: capture.dropped.console + capture.console.length - console.length,
      network: capture.dropped.network + capture.network.length - network.length,
    },
    counts: {
      console: console.length,
      errors: console.filter((entry) => entry.level === 'error').length,
      requests: network.length,
      failed: network.filter((r) => r.blocked || r.failed !== null || (r.status !== null && r.status >= 400))
        .length,
    },
    bytes,
  };
}
