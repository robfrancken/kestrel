import {
  CAPTURE_BODY_MAX_BYTES,
  CAPTURE_HEADER_VALUE_MAX_BYTES,
  CAPTURE_HEADERS_MAX,
  CAPTURE_MAIL_BODY_MAX_BYTES,
  CAPTURE_PATH_MAX,
  CAPTURE_REDACTED,
  CAPTURE_SQL_MAX_BYTES,
  CAPTURE_TEXT_MAX_BYTES,
  CAPTURE_REDACTED_HEADERS,
  type CapturedBody,
  type CapturedRequest,
  type QueryBinding,
} from '@suite/contracts';
import type { RecordedBody, RouterRecord } from '@suite/egress';

import { parseEnv } from '#core/projects/detect';
import { isSecretField, redactSecretShapes, redactTexts } from '#core/util/redact';
import type { SpoolLine } from './php/line';

// Capture and snapshot design §5.1: every record is redacted here, before it is stored, exported or shown, and nothing
// unredacted is logged. The router's records (13.20b) and the hook's spool lines (13.20c) both arrive raw.
// - Headers: Cookie, Set-Cookie, Authorization, Proxy-Authorization and any secret-looking name read [redacted].
// - Query and form fields and JSON keys at any depth: a secret-looking key's value, and Laravel's `_token`.
// - Multipart: a file part keeps its name, file name, type and size; a text part is a form field.
// - Free text (other text bodies, log and exception messages, mail): redactSecretShapes.
// - Bindings: a string that looks like a secret (a bcrypt or argon hash, a JWT, a long token) reads [redacted], and its
//   query is marked altered, which turns Explain off.
// - The site's own secrets (`secrets`, its `.env` values under secret-looking keys) are replaced wherever they appear.

type Pairs = [string, string][];

/** The HTTP side of a request as stored. */
export interface HttpPart {
  via: 'router' | 'share';
  visitor: string | null;
  method: string;
  path: string;
  query: { key: string; value: string }[];
  startedAt: string;
  ms: number | null;
  status: number | null;
  request: { headers: Pairs; body: CapturedBody | null };
  response: { headers: Pairs; body: CapturedBody | null } | null;
  asset: boolean;
  bodyTruncated: boolean;
}

/** The app side of a request as stored. */
export interface AppPart extends Pick<
  CapturedRequest,
  'route' | 'queries' | 'logs' | 'exceptions' | 'mail' | 'jobs'
> {
  method: string;
  path: string;
  startedAt: string;
  ms: number | null;
  status: number | null;
  truncated: SpoolLine['truncated'];
}

const NEVER_KEPT: ReadonlySet<string> = new Set(CAPTURE_REDACTED_HEADERS);
/** JSON deeper than this is redacted whole: a hostile body can't exhaust the stack. */
const MAX_DEPTH = 64;
/** A query, form or JSON key whose value capture redacts: secret-looking, or Laravel's `_token`. */
export const secretKey = (key: string): boolean => key === '_token' || isSecretField(key);

/**
 * `text` within `maxBytes` of UTF-8: redaction can lengthen a field past its cap ([redacted] is longer than a short
 * value), and the contract refuses a record with one. A character cut in two is dropped.
 */
export function cut(text: string, maxBytes: number): string {
  if (text.length * 3 <= maxBytes || Buffer.byteLength(text) <= maxBytes) return text;
  let out = Buffer.from(text).subarray(0, maxBytes).toString('utf8');
  while (Buffer.byteLength(out) > maxBytes) out = out.slice(0, -1);
  return out;
}

/** An `.env` key at a line's start; one line at a time, so its spaces never reach across lines. */
const ENV_KEY = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_.]{0,127})[ \t]*=/;
/** Values that stand for none: `MAIL_PASSWORD=null` must not turn every `null` into [redacted]. */
const PLACEHOLDER = /^(?:null|true|false|empty|\(null\)|\(empty\))$/i;
const SECRET_MIN_LENGTH = 4;

/** The site's own secrets (§5.1): its `.env` values under secret-looking keys, never a placeholder or a short value. */
export function envSecrets(text: string): string[] {
  const keys = text.split('\n').flatMap((line) => {
    const key = ENV_KEY.exec(line)?.[1];
    return key !== undefined && isSecretField(key) ? [key] : [];
  });
  return Object.values(parseEnv(text, keys)).filter(
    (value): value is string =>
      value !== undefined && value.length >= SECRET_MIN_LENGTH && !PLACEHOLDER.test(value.trim()),
  );
}
const status = (value: number | null): number | null =>
  value !== null && value >= 100 && value <= 599 ? value : null;

/** Free text: secret shapes, then the site's own secrets. */
const freeText = (text: string, secrets: readonly string[]): string =>
  redactTexts(redactSecretShapes(text), secrets);

function redactJson(value: unknown, secrets: readonly string[], depth = 0): unknown {
  if (depth > MAX_DEPTH) return CAPTURE_REDACTED;
  if (Array.isArray(value)) return value.map((item) => redactJson(item, secrets, depth + 1));
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        secretKey(key) ? CAPTURE_REDACTED : redactJson(item, secrets, depth + 1),
      ]),
    );
  return typeof value === 'string' ? redactTexts(value, secrets) : value;
}

function redactHeaders(pairs: readonly [string, string][], secrets: readonly string[]): Pairs {
  return pairs.map(([name, value]) => [
    name,
    NEVER_KEPT.has(name.toLowerCase()) || isSecretField(name)
      ? CAPTURE_REDACTED
      : cut(redactTexts(value, secrets), CAPTURE_HEADER_VALUE_MAX_BYTES),
  ]);
}

function redactQuery(raw: string, secrets: readonly string[]): { key: string; value: string }[] {
  return [...new URLSearchParams(raw)].slice(0, CAPTURE_HEADERS_MAX).map(([key, value]) => ({
    key: cut(key, CAPTURE_HEADER_VALUE_MAX_BYTES),
    value: secretKey(key)
      ? CAPTURE_REDACTED
      : cut(redactTexts(value, secrets), CAPTURE_HEADER_VALUE_MAX_BYTES),
  }));
}

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text.replaceAll('+', ' '));
  } catch {
    return text;
  }
};

/** A form body as sent, each secret-looking field's value replaced, the rest as encoded. */
function redactForm(raw: string, secrets: readonly string[]): string {
  return raw
    .split('&')
    .map((pair) => {
      const at = pair.indexOf('=');
      if (at === -1) return pair;
      const [key, value] = [pair.slice(0, at), pair.slice(at + 1)];
      if (secretKey(decoded(key))) return `${key}=${encodeURIComponent(CAPTURE_REDACTED)}`;
      const plain = decoded(value);
      const redacted = redactTexts(plain, secrets);
      return redacted === plain ? pair : `${key}=${encodeURIComponent(redacted)}`;
    })
    .join('&');
}

/** A multipart body as JSON: each text part a field, each file part its name, file name, type and size only. */
function redactMultipart(bytes: Uint8Array, contentType: string, secrets: readonly string[]): string | null {
  const boundary = /boundary="?([^";]+)"?/i.exec(contentType)?.[1];
  if (boundary === undefined) return null;
  const raw = Buffer.from(bytes).toString('latin1');
  const parts: unknown[] = [];
  for (const chunk of raw.split(`--${boundary}`).slice(1)) {
    if (chunk.startsWith('--')) break;
    const end = chunk.indexOf('\r\n\r\n');
    if (end === -1) continue;
    const head = chunk.slice(0, end);
    const content = chunk.slice(end + 4).replace(/\r\n$/, '');
    const name = /\bname="([^"]*)"/i.exec(head)?.[1] ?? '';
    const file = /\bfilename="([^"]*)"/i.exec(head)?.[1];
    if (file !== undefined) {
      const type = /^content-type:\s*(.+)$/im.exec(head)?.[1]?.trim() ?? '';
      parts.push({ name, file, type, size: content.length });
    } else {
      const value = Buffer.from(content, 'latin1').toString('utf8');
      parts.push({ name, value: secretKey(name) ? CAPTURE_REDACTED : redactTexts(value, secrets) });
    }
  }
  return JSON.stringify(parts);
}

function redactBody(
  recorded: RecordedBody | null,
  contentType: string,
  secrets: readonly string[],
): CapturedBody | null {
  if (recorded === null) return null;
  const type = recorded.type ?? '';
  const base = { type: type.slice(0, 256), bytes: recorded.bytes, truncated: recorded.truncated };
  if (recorded.kept === null) return { ...base, text: null };
  const capped = (text: string | null): CapturedBody => ({
    ...base,
    text: text === null ? null : cut(text, CAPTURE_BODY_MAX_BYTES),
  });
  if (type === 'multipart/form-data') return capped(redactMultipart(recorded.kept, contentType, secrets));
  const raw = new TextDecoder().decode(recorded.kept);
  if (type === 'application/x-www-form-urlencoded') return capped(redactForm(raw, secrets));
  if (/[/+]json$/.test(type))
    try {
      return capped(JSON.stringify(redactJson(JSON.parse(raw), secrets)));
    } catch {
      // Cut, or not JSON after all: shapes only.
    }
  return capped(freeText(raw, secrets));
}

const contentTypeOf = (pairs: readonly [string, string][]): string =>
  pairs.find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? '';

/** The router's record, redacted (§5.1). */
export function httpPart(record: RouterRecord, secrets: readonly string[]): HttpPart {
  const { request, response } = record;
  return {
    via: record.via,
    visitor: record.visitor,
    method: record.method.slice(0, 32),
    path: redactTexts(record.path, secrets).slice(0, CAPTURE_PATH_MAX),
    query: redactQuery(record.query, secrets),
    startedAt: new Date(record.startedAt).toISOString(),
    ms: record.ms,
    status: status(response?.status ?? null),
    request: {
      headers: redactHeaders(request.headers, secrets),
      body: redactBody(request.body, contentTypeOf(request.headers), secrets),
    },
    response:
      response === null
        ? null
        : {
            headers: redactHeaders(response.headers, secrets),
            body: redactBody(response.body, contentTypeOf(response.headers), secrets),
          },
    asset: record.asset,
    bodyTruncated: record.bodyTruncated || record.dropped !== null,
  };
}

const SECRET_BINDINGS = [
  /^\$2[abxy]?\$\d{2}\$[./A-Za-z0-9]{53}$/, // bcrypt
  /^\$argon2(?:id|i|d)\$/,
  /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/, // a JWT
];
const LONG_TOKEN = /^[A-Za-z0-9_\-+/=]{32,}$/;

/** A binding that looks like a secret reads [redacted]; any other value is left as the database got it. */
export function redactBinding(value: QueryBinding): QueryBinding {
  if (typeof value !== 'string') return value;
  const secret =
    SECRET_BINDINGS.some((pattern) => pattern.test(value)) ||
    (LONG_TOKEN.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value));
  return secret ? CAPTURE_REDACTED : value;
}

/** A log's context: JSON redacted by key when it parses, else by shape (it may have been cut). */
export function redactLogContext(context: string, secrets: readonly string[]): string {
  try {
    return JSON.stringify(redactJson(JSON.parse(context), secrets));
  } catch {
    return freeText(context, secrets);
  }
}

/** The hook's spool line, redacted (§5.1); null when its start time doesn't parse. */
export function appPart(line: SpoolLine, secrets: readonly string[]): AppPart | null {
  const started = Date.parse(line.startedAt);
  if (Number.isNaN(started)) return null;
  const free = (text: string) => freeText(text, secrets);
  return {
    method: line.method,
    path: redactTexts(line.path, secrets).slice(0, CAPTURE_PATH_MAX),
    startedAt: new Date(started).toISOString(),
    ms: line.ms,
    status: status(line.status),
    route: line.route,
    queries: line.queries.map((query) => {
      const bindings = query.bindings.map((value) => {
        const shaped = redactBinding(value);
        return typeof shaped === 'string' ? redactTexts(shaped, secrets) : shaped;
      });
      const sql = cut(redactTexts(query.sql, secrets), CAPTURE_SQL_MAX_BYTES);
      // A value or the SQL itself changed: Explain would run something else, so it is off (§7).
      const altered =
        query.altered === true ||
        sql !== query.sql ||
        bindings.some((value, at) => value !== query.bindings[at]);
      return {
        ...query,
        sql,
        bindings,
        ...(altered ? { altered: true } : {}),
      };
    }),
    logs: line.logs.map((log) => ({
      ...log,
      message: cut(free(log.message), CAPTURE_TEXT_MAX_BYTES),
      context:
        log.context === null ? null : cut(redactLogContext(log.context, secrets), CAPTURE_TEXT_MAX_BYTES),
    })),
    exceptions: line.exceptions.map((exception) => ({
      ...exception,
      message: cut(free(exception.message), CAPTURE_TEXT_MAX_BYTES),
    })),
    mail: line.mail.map((mail) => ({
      ...mail,
      subject: mail.subject === null ? null : cut(free(mail.subject), 998),
      text: mail.text === null ? null : cut(free(mail.text), CAPTURE_MAIL_BODY_MAX_BYTES),
      html: mail.html === null ? null : cut(free(mail.html), CAPTURE_MAIL_BODY_MAX_BYTES),
    })),
    jobs: line.jobs,
    truncated: line.truncated,
  };
}
