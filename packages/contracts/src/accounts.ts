import { z } from 'zod';

import { event, method, NoParams, VoidResult } from './catalog';
import { SuiteErrorSchema } from './errors';

// Review design §3.2, §3.6 and §3.13 (decision RV2): sign-ins to a code host, a suite-level record that any applet may
// use. Tokens never leave the core: the renderer sees an account's identity and state, never a credential. The core
// implements accounts.* in WP 14.2; until then it answers UNSUPPORTED and the mock answers.

/** Review Phase 3 plan §3.3 (WP 14.18): GitLab signs in through its device authorization grant, or a token. */
export const ACCOUNT_KINDS = ['github', 'gitlab'] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

/** How the account signed in: a GitHub App's device flow, or a pasted personal access token. */
export const ACCOUNT_AUTHS = ['app', 'token'] as const;
export type AccountAuth = (typeof ACCOUNT_AUTHS)[number];

/** The host an account signs in to when none is given. */
export const DEFAULT_ACCOUNT_HOST = 'github.com';
export const DEFAULT_GITLAB_HOST = 'gitlab.com';

/** The host a kind signs in to when none is given: github.com, or gitlab.com. */
export const defaultAccountHost = (kind: AccountKind): string =>
  kind === 'gitlab' ? DEFAULT_GITLAB_HOST : DEFAULT_ACCOUNT_HOST;

/**
 * `data.reason` of INVALID_INPUT from accounts.signIn.start and accounts.addToken: no client ID to sign in with, a host
 * another kind already signs in to (one kind per host), or a GitLab token whose user is a bot (a project or group
 * access token), whose approval never counts (review Phase 3 plan §3.3.2).
 */
export const ACCOUNT_INPUT_REASONS = ['clientIdRequired', 'hostKindTaken', 'botToken'] as const;

export interface Account {
  id: string;
  kind: AccountKind;
  host: string; // github.com, an Enterprise Server host, or <sub>.ghe.com; one account per kind and host
  login: string;
  name: string | null;
  auth: AccountAuth;
  state: 'ok' | 'expired'; // expired: the refresh failed or was refused, so the user signs in again
  refreshExpiresAt: string | null; // ISO; null for a token, whose expiry the core doesn't know
  tokenExpiresAt: string | null; // ISO; a pasted GitLab token's own expiry, when GitLab says it
  memoryOnly: boolean; // tokens held in core memory only: signed out when the core stops
}

/** What accounts.signIn.start returns. The device code itself stays in the core. */
export interface DeviceFlow {
  flowId: string;
  userCode: string; // meant to be shown: the user types it on the verification page
  verificationUri: string;
  expiresAt: string;
  intervalSeconds: number;
}

export const SIGN_IN_STATES = ['waiting', 'slowDown', 'done', 'denied', 'expired', 'failed'] as const;
export type SignInState = (typeof SIGN_IN_STATES)[number];

export const ACCOUNT_CHANGE_REASONS = ['created', 'updated', 'removed', 'expired'] as const;
export type AccountChangeReason = (typeof ACCOUNT_CHANGE_REASONS)[number];

/** `data` of AUTH_FAILED from an account's request: the refresh token ran out, or the user revoked the grant. */
export interface AccountAuthFailedData {
  reason: 'expired' | 'revoked';
}

/** `data` of ACCOUNT_REQUIRED: no account signs in to the repository's host. */
export interface AccountRequiredData {
  host: string;
}

export const REMOTE_FORBIDDEN_REASONS = ['appNotInstalled', 'permission', 'ssoRequired'] as const;

/** `data` of REMOTE_FORBIDDEN. Worded for any hosting provider, so GitLab reuses it. */
export interface RemoteForbiddenData {
  reason: (typeof REMOTE_FORBIDDEN_REASONS)[number];
  installUrl?: string; // the App's install page, for appNotInstalled
}

/** `data` of RATE_LIMITED: when the host's limit resets. */
export interface RateLimitedData {
  resetAt: string;
}

/**
 * A lowercase DNS name with at least one dot whose last label has a letter: github.com, github.acme.internal,
 * acme.ghe.com. Never an IP literal (127.0.0.1, 169.254.169.254): a token is only ever sent to a named host.
 */
export const ACCOUNT_HOST_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?=[a-z0-9-]*[a-z])[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The most accounts accounts.list returns: one per kind and host. */
export const ACCOUNTS_MAX = 100;
/** A login as a code host reports it, bots included (dependabot[bot]). */
export const LOGIN_MAX = 100;

export const AccountKindSchema = z.enum(ACCOUNT_KINDS);
export const AccountAuthSchema = z.enum(ACCOUNT_AUTHS);
export const AccountHostSchema = z.string().regex(ACCOUNT_HOST_PATTERN);
/** A host as the user typed it: trimmed and lowercased before it is checked. */
const hostInput = z.string().trim().toLowerCase().pipe(AccountHostSchema);
/** A GitHub App's client ID (Iv1.…, Iv23…): public, not a secret. */
const clientId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._-]{1,100}$/);
/** A personal access token: printable ASCII, no spaces. */
const token = z
  .string()
  .trim()
  .regex(/^[\x21-\x7e]{1,1024}$/);
const accountId = z.object({ accountId: z.string() });

export const AccountSchema = z.object({
  id: z.string(),
  kind: AccountKindSchema,
  host: AccountHostSchema,
  login: z.string().min(1).max(LOGIN_MAX),
  name: z.string().max(256).nullable(),
  auth: AccountAuthSchema,
  state: z.enum(['ok', 'expired']),
  refreshExpiresAt: z.string().nullable(),
  tokenExpiresAt: z.string().max(64).nullable().default(null),
  memoryOnly: z.boolean(),
});

export const DeviceFlowSchema = z.object({
  flowId: z.string(),
  userCode: z.string().min(1).max(64),
  verificationUri: z
    .string()
    .max(2048)
    .regex(/^https?:\/\/\S+$/),
  expiresAt: z.string(),
  intervalSeconds: z.number().int().min(1).max(3600),
});

export const SignInStateSchema = z.enum(SIGN_IN_STATES);
export const AccountChangeReasonSchema = z.enum(ACCOUNT_CHANGE_REASONS);

export const AccountAuthFailedDataSchema = z.object({ reason: z.enum(['expired', 'revoked']) });
export const AccountRequiredDataSchema = z.object({ host: AccountHostSchema });
export const RemoteForbiddenDataSchema = z.object({
  reason: z.enum(REMOTE_FORBIDDEN_REASONS),
  installUrl: z.string().max(2048).optional(),
});
export const RateLimitedDataSchema = z.object({ resetAt: z.string() });

export const RateLimitSchema = z.object({ remaining: z.number().int().nonnegative(), resetAt: z.string() });

export const ACCOUNTS_METHODS = {
  'accounts.list': method(NoParams, z.array(AccountSchema).max(ACCOUNTS_MAX), '14.2'),
  // Starts the device flow on the host (default: defaultAccountHost(kind)) with the given client ID (default:
  // brand.json's App; INVALID_INPUT data.reason 'clientIdRequired' when there is none). Progress arrives as
  // accounts.signIn.changed to the asking window; the account is saved on 'done'. While the flow runs, its hosts are
  // allowed under the egress source { kind: 'account', id: flowId }; a saved account's rules use
  // { kind: 'account', id: accountId }. A GitLab sign-in asks for the `api` scope (review Phase 3 plan §3.3.2).
  'accounts.signIn.start': method(
    z.object({
      kind: AccountKindSchema,
      host: hostInput.optional(),
      clientId: clientId.optional(),
      memoryOnly: z.boolean().optional(),
    }),
    DeviceFlowSchema,
    '14.2',
  ),
  // NOT_FOUND for a flow that ended, and for any window but the one that started it.
  'accounts.signIn.cancel': method(z.object({ flowId: z.string() }), VoidResult, '14.2'),
  // Validated with GET /user before it is saved. The core never logs this method's params.
  'accounts.addToken': method(
    z.object({
      kind: AccountKindSchema,
      host: hostInput.optional(),
      token,
      memoryOnly: z.boolean().optional(),
    }),
    AccountSchema,
    '14.2',
  ),
  'accounts.test': method(accountId, z.object({ login: z.string(), rateLimit: RateLimitSchema }), '14.2'),
  // Deletes the tokens and revokes the account's egress rules. The grant on the host stays (no client secret).
  'accounts.remove': method(accountId, VoidResult, '14.2'),
} as const;

export const ACCOUNTS_EVENTS = {
  // To the window that started the flow. `error` explains 'failed' (beyond spec §3.6: the dialog shows why).
  'accounts.signIn.changed': event(
    z.object({
      flowId: z.string(),
      state: SignInStateSchema,
      accountId: z.string().optional(),
      error: SuiteErrorSchema.optional(),
    }),
    'origin',
  ),
  'accounts.changed': event(
    z.object({ accountId: z.string(), reason: AccountChangeReasonSchema }),
    'broadcast',
  ),
} as const;
