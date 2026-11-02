import { suiteError, type SuiteErrorException } from '@suite/contracts';

import { hostMessage } from '../egress/http';
import { redactSecretShapes } from '../util/redact';

// An AI provider's errors as SuiteErrors (WP 5.16, plan §3.1.4). Each names the provider by host and port, never by
// URL; the provider's own message goes in `detail` with the key it may echo taken out, then any secret-shaped text,
// at most 500 characters.

const KEY_HINT = 'Replace the key in Settings → AI.';

/** The provider's own message: `error.message` (Anthropic, OpenAI), `error` as a string (Ollama), or `message`. */
function detailOf(body: unknown, key: string | null): { detail?: string } {
  const inner = (body as { error?: unknown } | null)?.error ?? body;
  const message = hostMessage(
    typeof inner === 'string' ? { message: inner } : inner,
    key === null ? [] : [key],
  );
  // hostMessage leaves a secret under 8 characters alone, as a common word: a message that still holds the key goes.
  if (message === undefined || (key !== null && message.includes(key))) return {};
  return { detail: redactSecretShapes(message).slice(0, 500) };
}

/** The furthest ahead `resetAt` goes: a provider's huge `retry-after` is still a rate limit (review of #468). */
const RESET_MAX_MS = 24 * 60 * 60 * 1000;

/**
 * `retry-after` in seconds or as an HTTP date, between now and a day ahead; now without one, or with one that reads as
 * neither.
 */
function resetAt(headers: Headers, now: Date): string {
  const header = headers.get('retry-after');
  const seconds = Number(header);
  const at =
    header === null
      ? Number.NaN
      : !Number.isNaN(seconds)
        ? now.getTime() + seconds * 1000
        : Date.parse(header);
  const clamped = Number.isNaN(at)
    ? now.getTime()
    : Math.min(Math.max(at, now.getTime()), now.getTime() + RESET_MAX_MS);
  return new Date(clamped).toISOString();
}

/** A non-2xx answer. `body` is the parsed error body, or null. */
export function providerError(
  answer: { host: string; status: number; headers: Headers; body: unknown },
  key: string | null,
  model: string,
  now = new Date(),
): SuiteErrorException {
  const { host, status } = answer;
  const detail = detailOf(answer.body, key);
  if (status === 401 || status === 403)
    return suiteError('AUTH_FAILED', `${host} refused the key`, { ...detail, hint: KEY_HINT });
  if (status === 429)
    return suiteError('RATE_LIMITED', `${host}'s rate limit is used up`, {
      ...detail,
      data: { resetAt: resetAt(answer.headers, now) },
      retryable: true,
    });
  if (status === 503 || status === 529)
    return suiteError('IO_ERROR', `${host} is busy`, { ...detail, retryable: true });
  if (status === 404) return suiteError('NOT_FOUND', `${host} has no model named ${model}`, detail);
  if (status === 400 || status === 413 || status === 422)
    return suiteError('INVALID_INPUT', `${host} refused the request`, detail);
  return suiteError('IO_ERROR', `${host} answered with an error (${status})`, {
    ...detail,
    retryable: status >= 500,
  });
}

/**
 * An `error` the provider sent in the middle of its stream, by its type (Anthropic's `error.type`, OpenAI's `type`
 * or `code`).
 */
export function streamError(
  host: string,
  error: unknown,
  key: string | null,
  now = new Date(),
): SuiteErrorException {
  const { type, code } = (error ?? {}) as { type?: unknown; code?: unknown };
  const kind = typeof type === 'string' ? type : typeof code === 'string' ? code : '';
  const detail = detailOf({ error }, key);
  switch (kind) {
    case 'rate_limit_error':
    case 'rate_limit_exceeded':
      return suiteError('RATE_LIMITED', `${host}'s rate limit is used up`, {
        ...detail,
        data: { resetAt: now.toISOString() },
        retryable: true,
      });
    case 'overloaded_error':
      return suiteError('IO_ERROR', `${host} is busy`, { ...detail, retryable: true });
    case 'authentication_error':
    case 'permission_error':
    case 'invalid_api_key':
      return suiteError('AUTH_FAILED', `${host} refused the key`, { ...detail, hint: KEY_HINT });
    case 'invalid_request_error':
      return suiteError('INVALID_INPUT', `${host} refused the request`, detail);
    default:
      return suiteError('IO_ERROR', `${host} stopped with an error`, { ...detail, retryable: true });
  }
}
