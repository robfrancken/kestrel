import { CAPTURE_REDACTED, CAPTURED_REQUEST_ID_PATTERN, type CapturedRequest } from '@suite/contracts';
import type { CommonStatusTone } from '@suite/ui-kit';

import { analyse, summaryParts, type Lens } from '#app/shared/lens';

// The request inspector (capture and snapshot design §8.4): what its views work out from a captured request. Copy as
// cURL leaves out every redacted header and field, so a pasted command never carries `[redacted]` as a value, and the
// headers the router adds itself, so a replay is a fresh request (hunt 7); the queries read through the shared query
// lens, as a code run's do.

/** A word the shell reads as one argument, whatever it holds. */
const quote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/** The headers the router adds to a request it forwards (egress router/proxy.ts), in lowercase. */
const routerHeader = (name: string): boolean => {
  const lower = name.toLowerCase();
  return lower.startsWith('x-forwarded-') || lower === 'x-request-id' || lower === 'x-suite-via';
};

/**
 * The request as a curl command against `origin` (the site's URL), without any redacted header or field, or any header
 * the router added.
 */
export function curlOf(request: CapturedRequest, origin: string): string {
  const pairs = request.query.filter(({ value }) => value !== CAPTURE_REDACTED);
  const query =
    pairs.length === 0
      ? ''
      : `?${new URLSearchParams(pairs.map(({ key, value }) => [key, value])).toString()}`;
  const parts = ['curl', '-X', request.method, quote(`${origin}${request.path}${query}`)];
  for (const [name, value] of request.request.headers)
    if (value !== CAPTURE_REDACTED && !routerHeader(name)) parts.push('-H', quote(`${name}: ${value}`));
  const body = request.request.body?.text ?? null;
  if (body !== null && body !== '') parts.push('--data-raw', quote(body));
  return parts.join(' ');
}

const CLOCK = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });
const DAY_CLOCK = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' });

/** When a request started, for its row (hunt 7): the time to the second, with the date when it wasn't today. */
export function requestTime(startedAt: string, now: Date): string {
  const at = new Date(startedAt);
  return (at.toDateString() === now.toDateString() ? CLOCK : DAY_CLOCK).format(at);
}

/** A query origin or exception frame's file, for the editor: relative ones are the site's root's. */
export function editorPath(root: string, file: string): string {
  return /^(?:\/|[A-Za-z]:[\\/])/.test(file) ? file : `${root.replace(/[\\/]+$/, '')}/${file}`;
}

/** The request's queries through the query lens. */
export function lensOf(request: CapturedRequest, slowMs: number): Lens {
  return analyse(
    request.queries.map((query) => ({ type: 'query' as const, ...query })),
    { slowMs },
  );
}

/** The lens's summary line as the inspector's own locale keys (`sites.requests.lens.summary.*`) and values. */
export function lensSummary(lens: Lens): Array<{ key: string; params: Record<string, string | number> }> {
  return summaryParts(lens).map(({ key, params }) => ({
    key: `sites.requests.lens.summary.${key.slice(key.lastIndexOf('.') + 1)}`,
    params,
  }));
}

export const isRequestId = (id: string): boolean => CAPTURED_REQUEST_ID_PATTERN.test(id);

/** One part of a multipart body as the core keeps it: a text field, or a file by its name, type and size only. */
export type MultipartPart =
  { name: string; value: string } | { name: string; file: string; type: string; size: number };

const isPart = (part: unknown): part is MultipartPart => {
  if (part === null || typeof part !== 'object') return false;
  const each = part as Record<string, unknown>;
  if (typeof each['name'] !== 'string') return false;
  return (
    typeof each['value'] === 'string' ||
    (typeof each['file'] === 'string' && typeof each['type'] === 'string' && typeof each['size'] === 'number')
  );
};

/** A multipart body's parts (the core stores them as JSON, review of #366), or null when the text isn't that. */
export function multipartParts(text: string): MultipartPart[] | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) && parsed.every(isPart) ? parsed : null;
  } catch {
    return null;
  }
}

/** A response status in its colour (UI design pass v2, board OutRequests): 5xx red, 4xx amber, 3xx blue, 2xx green. */
export function statusTone(status: number | null): CommonStatusTone {
  if (status === null) return 'neutral';
  if (status >= 500) return 'danger';
  if (status >= 400) return 'warning';
  if (status >= 300) return 'info';
  return 'success';
}

const METHOD_TONES: Readonly<Record<string, CommonStatusTone>> = {
  GET: 'info',
  POST: 'success',
  PUT: 'warning',
  PATCH: 'warning',
  DELETE: 'danger',
};
/** A request method in its colour; any other method grey. */
export const methodTone = (method: string): CommonStatusTone => METHOD_TONES[method] ?? 'neutral';

const TONE_TEXT: Readonly<Record<CommonStatusTone, string>> = {
  info: 'text-info',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
  neutral: 'text-text-2',
};
/** A method's colour as a text class. */
export const methodClass = (method: string): string => TONE_TEXT[methodTone(method)];
