import {
  endpointData,
  isSuiteError,
  suiteError,
  type EgressPurpose,
  type SuiteErrorException,
} from '@suite/contracts';
import type { EgressGate } from '@suite/egress';

// HTTP through the egress gate for the core's own clients (review design §3.2; the AI providers, WP 5.16): one JSON
// request and its answer, a body read with a cap, network failures as SuiteErrors, and a host's own message with the
// secrets it echoes taken out. Nothing here ever puts a URL, a header or a token into an error or a log line: only the
// host name, the status and the host's own `message` (as `detail`).

/** A request that takes longer is refused with TIMEOUT. */
const TIMEOUT_MS = 30_000;
/** A larger answer is refused: no endpoint we call returns more. */
export const MAX_BODY_BYTES = 10 * 1024 * 1024;

export interface HttpResult {
  status: number;
  headers: Headers;
  body: unknown;
}

export interface HttpRequest {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT';
  headers: Record<string, string>;
  body?: string;
}

const NETWORK_CODES: Record<string, 'CONNECTION_REFUSED' | 'CONNECTION_TIMEOUT'> = {
  ECONNREFUSED: 'CONNECTION_REFUSED',
  ECONNRESET: 'CONNECTION_REFUSED',
  ENOTFOUND: 'CONNECTION_REFUSED',
  EAI_AGAIN: 'CONNECTION_REFUSED',
  EHOSTUNREACH: 'CONNECTION_REFUSED',
  ETIMEDOUT: 'CONNECTION_TIMEOUT',
  UND_ERR_CONNECT_TIMEOUT: 'CONNECTION_TIMEOUT',
};

function causeCode(error: unknown): string | undefined {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  return typeof cause?.code === 'string' ? cause.code : undefined;
}

/**
 * A fetch to `url` that failed to reach it (refused, reset, unresolved, timed out connecting), retryable. The message
 * names `host`; `data` holds the URL's host and port only (02 §5.az).
 */
export function networkError(error: unknown, host: string, url: string): SuiteErrorException {
  const code = NETWORK_CODES[causeCode(error) ?? ''] ?? 'CONNECTION_REFUSED';
  const { hostname, port, protocol } = new URL(url);
  const data = endpointData(hostname, port === '' ? (protocol === 'http:' ? 80 : 443) : Number(port));
  return suiteError(code, `Couldn't reach ${host}`, { retryable: true, data: { ...data } });
}

/**
 * The answer's text, refused once it passes `maxBytes`: by its declared length, unread, else while it is read, and
 * the rest cancelled unread.
 */
export async function readText(response: Response, host: string, maxBytes = MAX_BODY_BYTES): Promise<string> {
  const tooLarge = () => suiteError('IO_ERROR', `${host} sent too large an answer`);
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw tooLarge();
  }
  if (response.body === null) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** Sends `request` to `url` through the gate and reads the JSON answer, whatever its status. */
export async function sendJson(
  gate: EgressGate,
  purpose: EgressPurpose,
  url: string,
  request: HttpRequest,
  signal: AbortSignal,
): Promise<HttpResult> {
  const host = new URL(url).hostname;
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const response = await gate.fetch(
      url,
      { ...request, signal: AbortSignal.any([signal, timeout]) },
      purpose,
    );
    if (response.status === 304 || response.status === 204)
      return { status: response.status, headers: response.headers, body: null };
    const text = await readText(response, host);
    return { status: response.status, headers: response.headers, body: parseJson(text) };
  } catch (error) {
    if (isSuiteError(error)) throw error;
    if (signal.aborted) throw suiteError('CANCELLED', 'The request was cancelled');
    if (timeout.aborted) throw suiteError('TIMEOUT', `${host} didn't answer in time`, { retryable: true });
    throw networkError(error, host, url);
  }
}

/** The answer's JSON, or null when it has none (an empty body, an HTML error page). */
export function parseJson(text: string): unknown {
  if (text === '') return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** A token GitHub or GitLab names by its prefix, which a host may echo in its message. */
const TOKEN = /\b(?:gh[pousr]_|github_pat_|gl(?:pat|oas|rt|ft|ptt|cbt|dt|soat)-)[A-Za-z0-9_-]+/g;

/** GitLab's validation message: `{ field: ['is invalid', …] }`, as one line. */
const flatten = (message: object): string =>
  Object.entries(message)
    .map(([field, said]) => `${field} ${Array.isArray(said) ? said.map(String).join(', ') : String(said)}`)
    .join('; ');

/** A secret short enough to be a common word isn't searched for: no token is. */
const SECRET_MIN = 8;

/**
 * The host's own message, a string or (GitLab) an object of fields: one line, at most 500 characters, with any token
 * it echoes taken out: each of `sent` (the request's own, whatever its shape: GitLab's OAuth tokens have no prefix),
 * then any token with a known prefix (security review of #353).
 */
export function hostMessage(body: unknown, sent: readonly string[] = []): string | undefined {
  const message = (body as { message?: unknown } | null)?.message;
  const text =
    typeof message === 'string'
      ? message
      : message !== null && typeof message === 'object'
        ? flatten(message)
        : null;
  if (text === null) return undefined;
  const scrubbed = sent
    .filter((secret) => secret.length >= SECRET_MIN)
    .reduce((out, secret) => out.replaceAll(secret, '[token]'), text);
  return scrubbed.replace(TOKEN, '[token]').replace(/\s+/g, ' ').trim().slice(0, 500);
}
