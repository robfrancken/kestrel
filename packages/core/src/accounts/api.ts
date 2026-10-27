import type { Account, AccountKind } from '@suite/contracts';

// Review design §3.7: the accounts service other core code signs its requests with (decision RV2: shared, so a later
// applet can reuse a sign-in). Frozen by WP 14.1 so WPs 14.2 and 14.3 can be built at the same time; WP 14.2
// implements it in this folder. Tokens never leave it.

/**
 * One authorized JSON request to the account's API root (https://api.github.com, https://<host>/api/v3, GitLab's
 * https://<host>/api/v4 …).
 */
export interface AccountRequest {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT';
  /**
   * From the API root, e.g. `/repos/acme/shop/pulls`; each segment already encoded. Never a query string. On GitLab a
   * segment may be a whole path with its slashes encoded (`/projects/acme%2Fweb%2Fshop`).
   */
  path: string;
  /** A list repeats its key (`refs[]=a&refs[]=b`, GitLab's merge_base). */
  query?: Record<string, string | readonly string[]>;
  body?: unknown;
  /** Sent as If-None-Match; a 304 resolves with status 304 and a null body, and costs no rate limit. */
  etag?: string | null;
  /** The egress reason the request is listed under: `api` (the REST API) or `signIn` (the device flow host). */
  reason: 'api' | 'signIn';
}

export interface AccountResponse {
  status: number;
  etag: string | null;
  body: unknown;
  rateLimit: { remaining: number; resetAt: string };
}

export interface AccountsApi {
  /** The account that signs in to `host` (one per kind and host), or null. */
  forHost(kind: AccountKind, host: string): Account | null;
  /**
   * Refreshes the access token first when it expires within 5 minutes (single-flight per account) and once more
   * after a 401. Resolves for 2xx and 304; otherwise rejects with the §3.2 mapping: AUTH_FAILED (data.reason
   * 'expired' | 'revoked'), REMOTE_FORBIDDEN, RATE_LIMITED, NOT_FOUND, INVALID_INPUT for a 422, CONNECTION_REFUSED,
   * CONNECTION_TIMEOUT, TIMEOUT, EGRESS_DENIED. The host's own `message` goes in `detail`; no header or URL with a
   * token ever does. Never follows a redirect to another host.
   */
  request(accountId: string, req: AccountRequest, signal: AbortSignal): Promise<AccountResponse>;
  /**
   * Calls `listener` with each account that goes away: removed, or replaced by a new sign-in to its host. What other
   * code keeps per account (a cache) goes with it. Returns the function that stops listening.
   */
  onRemoved(listener: (accountId: string) => void): () => void;
}
