import { brand } from '@suite/brand';
import { suiteError, type AccountKind, type EgressPurpose, type EgressSource } from '@suite/contracts';
import type { EgressGate } from '@suite/egress';

import type { AccountRequest } from './api';
import { hostEndpoints } from './hosts';
import { hostError, sendJson, type HttpResult } from './http';
import type { Tokens } from './vault';

// Review design §3.2: the requests an account makes to its host: the sign-in forms on the web side (/login/…, GitLab's
// /oauth/…) and authorized API calls, each under the egress source of the account (or of the sign-in in progress) that
// makes it. Review Phase 3 plan §3.3.3: each with its kind's headers and path rules.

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

/** Where an account signs in: its kind and its host. */
export interface HostRef {
  kind: AccountKind;
  host: string;
}

/** A byte an encoded GitLab path may not hold: a control byte, a dot or a backslash (review focus 4). */
const refusedByte = (byte: number): boolean => byte < 0x20 || byte === 0x7f || byte === 0x2e || byte === 0x5c;

/**
 * A path from the API root: segments already encoded, no query, fragment or dot segment. An encoded dot or slash is
 * refused too: a server that decodes `%2e%2e` or `..%2f` before it resolves the path would climb out of `/api/v3`.
 * GitLab names a project, a file or a branch by its whole path with each `/` encoded, so there `%2F` is allowed: the
 * dot-segment test runs on the path with it decoded, as GitLab reads it, and any other escape must be a printable byte
 * that isn't a dot or a backslash (review Phase 3 plan §3.3.3).
 */
export function checkPath(kind: AccountKind, path: string): void {
  const read = kind === 'gitlab' ? path.replace(/%2F/gi, '/') : path;
  const escapes = [...path.matchAll(/%([0-9A-Fa-f]{2})/g)].map((found) => parseInt(found[1]!, 16));
  if (
    !/^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/.test(path) ||
    /%(?![0-9A-Fa-f]{2})/.test(path) ||
    /(?:^|\/)\.\.?(?:\/|$)/.test(read) ||
    (kind === 'gitlab' ? escapes.some(refusedByte) : /%2[ef]/i.test(path))
  )
    throw suiteError('INTERNAL', 'Not an API path');
}

/** Each kind's headers: GitHub's media type and API version; GitLab's plain JSON. */
function headersOf(kind: AccountKind, accessToken: string): Record<string, string> {
  const common = { Authorization: `Bearer ${accessToken}`, 'User-Agent': brand.executableName };
  return kind === 'gitlab'
    ? { Accept: 'application/json', ...common }
    : { Accept: 'application/vnd.github+json', ...common, 'X-GitHub-Api-Version': API_VERSION };
}

/** A GitLab token's expiry date (`2027-01-31`) as the moment it ends; null for anything else. */
const dayExpiry = (value: unknown): string | null => {
  const day = str(value);
  return day !== null && /^\d{4}-\d{2}-\d{2}$/.test(day) ? `${day}T00:00:00.000Z` : null;
};

export interface HostCalls {
  /** POSTs a form to the host's web side, e.g. `/login/device/code`, and reads the JSON answer. */
  postForm(
    sourceId: string,
    where: HostRef,
    path: string,
    form: Record<string, string>,
    signal: AbortSignal,
  ): Promise<HttpResult>;
  /** An API request with `accessToken`, whatever the answer's status. */
  send(
    sourceId: string,
    where: HostRef,
    accessToken: string,
    req: AccountRequest,
    signal: AbortSignal,
  ): Promise<HttpResult>;
  /** GET /user with a token that isn't saved yet (a new sign-in, a pasted token); `bot` for a GitLab project bot. */
  whoAmI(
    sourceId: string,
    where: HostRef,
    accessToken: string,
    signal: AbortSignal,
  ): Promise<{ login: string; name: string | null; bot: boolean }>;
  /**
   * GitLab: a pasted token's own expiry and scopes (GET /personal_access_tokens/self); each null when GitLab doesn't
   * say, and both on GitHub.
   */
  tokenInfo(
    sourceId: string,
    where: HostRef,
    accessToken: string,
    signal: AbortSignal,
  ): Promise<{ expiresAt: string | null; scopes: string[] | null }>;
  /** The device flow's and a refresh's token answer, or null when it holds none. */
  tokensFrom(body: unknown): Tokens | null;
}

export function createHostCalls(gate: EgressGate, now: () => Date): HostCalls {
  const expiry = (seconds: unknown): string | null => {
    const n = num(seconds);
    return n === null ? null : new Date(now().getTime() + n * 1000).toISOString();
  };

  const send: HostCalls['send'] = (sourceId, where, accessToken, req, signal) => {
    checkPath(where.kind, req.path);
    const { web, api } = hostEndpoints(where.host, where.kind);
    const pairs = Object.entries(req.query ?? {}).flatMap(([key, value]) =>
      typeof value === 'string' ? [[key, value]] : value.map((one) => [key, one]),
    );
    const query = pairs.length === 0 ? '' : `?${new URLSearchParams(pairs).toString()}`;
    const headers = headersOf(where.kind, accessToken);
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
    postForm: (sourceId, where, path, form, signal) =>
      sendJson(
        gate,
        purpose(sourceId, 'signIn'),
        `${hostEndpoints(where.host, where.kind).web}${path}`,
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

    async whoAmI(sourceId, where, accessToken, signal) {
      const result = await send(
        sourceId,
        where,
        accessToken,
        { method: 'GET', path: '/user', reason: 'api' },
        signal,
      );
      if (result.status !== 200) throw hostError(where.host, result, now(), where.kind, [accessToken]);
      const answer = result.body as {
        login?: unknown;
        username?: unknown;
        name?: unknown;
        bot?: unknown;
      } | null;
      // GitLab names the user `username`, and says when it is a project or group bot.
      const login = str(where.kind === 'gitlab' ? answer?.username : answer?.login);
      if (login === null) throw suiteError('IO_ERROR', `${where.host} didn't say who signed in`);
      return { login, name: str(answer?.name), bot: where.kind === 'gitlab' && answer?.bot === true };
    },

    async tokenInfo(sourceId, where, accessToken, signal) {
      if (where.kind !== 'gitlab') return { expiresAt: null, scopes: null };
      const result = await send(
        sourceId,
        where,
        accessToken,
        { method: 'GET', path: '/personal_access_tokens/self', reason: 'api' },
        signal,
      );
      if (result.status !== 200) return { expiresAt: null, scopes: null };
      const answer = result.body as { expires_at?: unknown; scopes?: unknown } | null;
      const scopes = Array.isArray(answer?.scopes)
        ? answer.scopes.filter((s) => typeof s === 'string')
        : null;
      return { expiresAt: dayExpiry(answer?.expires_at), scopes };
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
