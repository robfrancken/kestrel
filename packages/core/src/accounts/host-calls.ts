import { brand } from '@suite/brand';
import { suiteError, type EgressPurpose, type EgressSource } from '@suite/contracts';
import type { EgressGate } from '@suite/egress';

import type { AccountRequest } from './api';
import { hostEndpoints } from './hosts';
import { hostError, sendJson, type HttpResult } from './http';
import type { Tokens } from './vault';

// Review design §3.2: the requests an account makes to its host: the sign-in forms on the web side (/login/…) and
// authorized API calls, each under the egress source of the account (or of the sign-in in progress) that makes it.

/** GitHub's REST API version the client is written against. */
const API_VERSION = '2022-11-28';

export const accountOwner = (id: string): EgressSource => ({ kind: 'account', id });

const purpose = (sourceId: string, reason: 'api' | 'signIn'): EgressPurpose => ({
  applet: 'core',
  reason,
  source: accountOwner(sourceId),
});

export const str = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;
export const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/**
 * A path from the API root: segments already encoded, no query, fragment or dot segment. An encoded dot or slash is
 * refused too: a server that decodes `%2e%2e` or `..%2f` before it resolves the path would climb out of `/api/v3`.
 */
function checkPath(path: string): void {
  if (
    !/^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/.test(path) ||
    /(?:^|\/)\.\.?(?:\/|$)/.test(path) ||
    /%2[ef]/i.test(path)
  )
    throw suiteError('INTERNAL', 'Not an API path');
}

export interface HostCalls {
  /** POSTs a form to the host's web side, e.g. `/login/device/code`, and reads the JSON answer. */
  postForm(
    sourceId: string,
    host: string,
    path: string,
    form: Record<string, string>,
    signal: AbortSignal,
  ): Promise<HttpResult>;
  /** An API request with `accessToken`, whatever the answer's status. */
  send(
    sourceId: string,
    host: string,
    accessToken: string,
    req: AccountRequest,
    signal: AbortSignal,
  ): Promise<HttpResult>;
  /** GET /user with a token that isn't saved yet (a new sign-in, a pasted token). */
  whoAmI(
    sourceId: string,
    host: string,
    accessToken: string,
    signal: AbortSignal,
  ): Promise<{ login: string; name: string | null }>;
  /** The device flow's and a refresh's token answer, or null when it holds none. */
  tokensFrom(body: unknown): Tokens | null;
}

export function createHostCalls(gate: EgressGate, now: () => Date): HostCalls {
  const expiry = (seconds: unknown): string | null => {
    const n = num(seconds);
    return n === null ? null : new Date(now().getTime() + n * 1000).toISOString();
  };

  const send: HostCalls['send'] = (sourceId, host, accessToken, req, signal) => {
    checkPath(req.path);
    const { web, api } = hostEndpoints(host);
    const query = req.query === undefined ? '' : `?${new URLSearchParams(req.query).toString()}`;
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${accessToken}`,
      'User-Agent': brand.executableName,
      'X-GitHub-Api-Version': API_VERSION,
    };
    if (req.etag) headers['If-None-Match'] = req.etag;
    if (req.body !== undefined) headers['Content-Type'] = 'application/json';
    return sendJson(
      gate,
      purpose(sourceId, req.reason),
      `${req.reason === 'signIn' ? web : api}${req.path}${query}`,
      { method: req.method, headers, ...(req.body === undefined ? {} : { body: JSON.stringify(req.body) }) },
      signal,
    );
  };

  return {
    postForm: (sourceId, host, path, form, signal) =>
      sendJson(
        gate,
        purpose(sourceId, 'signIn'),
        `${hostEndpoints(host).web}${path}`,
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': brand.executableName,
          },
          body: new URLSearchParams(form).toString(),
        },
        signal,
      ),

    send,

    async whoAmI(sourceId, host, accessToken, signal) {
      const result = await send(
        sourceId,
        host,
        accessToken,
        { method: 'GET', path: '/user', reason: 'api' },
        signal,
      );
      if (result.status !== 200) throw hostError(host, result, now());
      const answer = result.body as { login?: unknown; name?: unknown } | null;
      const login = str(answer?.login);
      if (login === null) throw suiteError('IO_ERROR', `${host} didn't say who signed in`);
      return { login, name: str(answer?.name) };
    },

    tokensFrom(body) {
      const answer = body as Record<string, unknown> | null;
      const accessToken = str(answer?.['access_token']);
      if (accessToken === null) return null;
      return {
        accessToken,
        refreshToken: str(answer?.['refresh_token']),
        accessExpiresAt: expiry(answer?.['expires_in']),
        refreshExpiresAt: expiry(answer?.['refresh_token_expires_in']),
      };
    },
  };
}
