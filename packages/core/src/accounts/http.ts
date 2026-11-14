import { suiteError, type AccountKind, type SuiteErrorException } from '@suite/contracts';

import { hostMessage, type HttpResult } from '../egress/http';

// Review design §3.2: a code host's errors as SuiteErrors, and its rate limit. The request itself, and the host's own
// message with the tokens it echoes taken out, are the core's shared HTTP helpers (egress/http.ts).

export { sendJson, type HttpResult } from '../egress/http';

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
