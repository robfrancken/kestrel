import {
  isSuiteError,
  suiteError,
  type AccountKind,
  type EgressPurpose,
  type SuiteErrorException,
} from '@suite/contracts';
import type { EgressGate } from '@suite/egress';

// Review design §3.2: one JSON request to a code host through the egress gate, and the host's errors as SuiteErrors.
// Nothing here ever puts a URL, a header or a token into an error or a log line: only the host name, the status and
// the host's own `message` (as `detail`).

/** A request that takes longer is refused with TIMEOUT. */
const TIMEOUT_MS = 30_000;
/** A larger answer is refused: no endpoint we call returns more. */
const MAX_BODY_BYTES = 10 * 1024 * 1024;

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

/** The answer's text, refused once it passes MAX_BODY_BYTES: by its declared length, else while it is read. */
async function readText(response: Response, host: string): Promise<string> {
  const tooLarge = () => suiteError('IO_ERROR', `${host} sent too large an answer`);
  if (Number(response.headers.get('content-length')) > MAX_BODY_BYTES) {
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
    if (size > MAX_BODY_BYTES) {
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
    const code = NETWORK_CODES[causeCode(error) ?? ''] ?? 'CONNECTION_REFUSED';
    throw suiteError(code, `Couldn't reach ${host}`, { retryable: true });
  }
}

/** The answer's JSON, or null when it has none (an empty body, an HTML error page). */
function parseJson(text: string): unknown {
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

/**
 * x-ratelimit-* (GitHub) or RateLimit-* (GitLab) as the contract has it. Without them (many self-managed GitLab hosts)
 * the reset is now, which the watcher reads as nothing to wait for.
 */
export function rateLimitOf(headers: Headers, now: Date): { remaining: number; resetAt: string } {
  const header = (name: string) => headers.get(`x-ratelimit-${name}`) ?? headers.get(`ratelimit-${name}`);
  const remaining = Number(header('remaining'));
  const reset = Number(header('reset'));
  return {
    remaining: Number.isInteger(remaining) && remaining >= 0 ? remaining : 0,
    resetAt: (Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000) : now).toISOString(),
  };
}

/**
 * A non-2xx answer as a SuiteError (§3.2). A 401's `data.reason` is the caller's to set. On GitLab a 409 is a conflict
 * (an approve of a head that moved), which the provider turns into REVIEW_STALE (Phase 3 plan §3.3.3). `sent`: the
 * secrets the request carried, kept out of the detail.
 */
export function hostError(
  host: string,
  result: HttpResult,
  now: Date,
  kind: AccountKind = 'github',
  sent: readonly string[] = [],
): SuiteErrorException {
  const detail = hostMessage(result.body, sent);
  const extras = detail === undefined ? {} : { detail };
  const { status, headers } = result;
  if (status === 401)
    return suiteError('AUTH_FAILED', `${host} refused the sign-in`, {
      ...extras,
      data: { reason: 'revoked' },
    });
  const limited =
    status === 429 ||
    (status === 403 &&
      (headers.get('x-ratelimit-remaining') === '0' ||
        headers.get('ratelimit-remaining') === '0' ||
        /rate limit/i.test(detail ?? '')));
  if (limited) {
    const retryAfter = Number(headers.get('retry-after'));
    const resetAt =
      Number.isFinite(retryAfter) && retryAfter > 0
        ? new Date(now.getTime() + retryAfter * 1000).toISOString()
        : rateLimitOf(headers, now).resetAt;
    return suiteError('RATE_LIMITED', `${host}'s rate limit is used up`, {
      ...extras,
      data: { resetAt },
      retryable: true,
    });
  }
  // GitLab's answer to a token without the scope the call needs (a read_api token posting).
  if (status === 403 && (result.body as { error?: unknown } | null)?.error === 'insufficient_scope')
    return suiteError(
      'REMOTE_FORBIDDEN',
      `${host} refused this request: the sign-in lacks the api scope it needs`,
      {
        ...extras,
        data: { reason: 'permission' },
      },
    );
  if (status === 403) {
    const reason = /SAML|SSO/i.test(detail ?? '') ? 'ssoRequired' : 'permission';
    return suiteError('REMOTE_FORBIDDEN', `${host} refused this request`, { ...extras, data: { reason } });
  }
  if (status === 404)
    return suiteError('NOT_FOUND', `${host} has no such item, or this account can't see it`, extras);
  if (status === 422) return suiteError('INVALID_INPUT', `${host} refused the request as invalid`, extras);
  if (status === 409 && kind === 'gitlab')
    return suiteError('INVALID_INPUT', `${host} refused the request: it conflicts with a change there`, {
      ...extras,
      data: { reason: 'conflict' },
    });
  return suiteError('IO_ERROR', `${host} answered with an error (${status})`, {
    ...extras,
    retryable: status >= 500,
  });
}
