import { isSuiteError, suiteError, type AuthConfig, type EgressPurpose } from '@suite/contracts';
import type { EgressGate } from '@suite/egress';
import { z } from 'zod';

import type { HostRule } from '#core/egress';
import { seal, type Sealed } from '#core/runtime/sealed';
import { classifyCloudFailure, cloudToolFailed } from '#core/tunnels/errors';
import { cloudToolOnce, ONE_SHOT_OUTPUT_CAP, type CloudOneShotDeps } from '#core/tunnels/one-shot';
import type { CloudToolLaunch } from '#core/tunnels/tools';
import { clampExpiry } from './expiry';
import type { MintedToken } from './tokens';

// WP 5.19 plan §3.5 (PR 8): Azure Entra ID sign-in for PostgreSQL and MySQL, a token for the `oss-rdbms` resource used
// as the password. `default` asks the user's own `az` (their `az login`), which runs with telemetry off; `clientSecret`
// posts the connection's client secret to Entra's token endpoint through the egress gate, with no redirect and only the
// connection's own rules (the open registers `entraEgressRules` in its one rule set: approval change 1). The tenant is
// lowercased, then checked, before it reaches a URL or `--tenant=`. The token leaves only sealed; no error, ledger row
// or detail holds it or the secret (entra-leaks.test.ts). Entra's TLS rule (verify-full) is `cloudConflict`'s.

export type EntraAuth = Extract<AuthConfig, { kind: 'azureEntra' }>;

/** A minted token: sealed, with when it stops working (epoch ms); what the provider's `TokenMinter` answers. */
export interface EntraToken extends MintedToken {
  kind: 'azureEntra';
}

export const ENTRA_LOGIN_HOST = 'login.microsoftonline.com';
/** The resource every Azure Database for PostgreSQL and MySQL server accepts a token for. */
const SCOPE = 'https://ossrdbms-aad.database.windows.net/.default';
/** The longest token taken: Entra's are a few KiB. */
const TOKEN_MAX = 16 * 1024;
/** The most of Entra's answer read. */
const ANSWER_MAX = 64 * 1024;
/** How long `az` and Entra's token endpoint may take (plan §7). */
const TIMEOUT_MS = 60_000;

const JWT = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const TENANT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** An application (client) id: a GUID, in either case. */
const CLIENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A verified domain: labels of letters, digits and inner hyphens, at least two of them. */
const TENANT_DOMAIN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const tenantRefused = (field: string) =>
  suiteError('INVALID_INPUT', 'The Entra tenant must be a tenant id or a verified domain', {
    data: { reason: 'cloudField', problems: [{ field, reason: 'format' }] },
  });

/** The tenant lowercased, or null without one; INVALID_INPUT unless it is a tenant id or a verified domain. */
export function entraTenant(tenantId: string | null): string | null {
  if (tenantId === null) return null;
  const tenant = tenantId.trim().toLowerCase();
  if (!TENANT_ID.test(tenant) && !TENANT_DOMAIN.test(tenant)) throw tenantRefused('auth.tenantId');
  return tenant;
}

/** The rules the open adds to its one rule set: Entra's host, when the core itself signs in with a client secret. */
export function entraEgressRules(auth: EntraAuth): HostRule[] {
  return auth.method === 'clientSecret' ? [{ host: ENTRA_LOGIN_HOST, port: 443, protocol: 'https' }] : [];
}

export interface EntraDeps {
  signal: AbortSignal;
  /** `az`, found and approved (`ensureCloudTool`); only `default` asks for it. */
  az(): Promise<CloudToolLaunch>;
  /** The connection's `cloudSecret`; only `clientSecret` asks for it. */
  secret(): Promise<string | null>;
  gate: Pick<EgressGate, 'fetch'>;
  /** The connection's sign-in purpose (`grant.purpose(EGRESS_REASONS.signIn)`). */
  purpose: EgressPurpose;
  now?: () => number;
  /** `az`'s run: its environment, home and runner. */
  oneShot?: Omit<CloudOneShotDeps, 'signal'>;
  /** Tests only: a loopback stand-in for Entra's token endpoint. */
  loginOrigin?: string;
  /** Tests only: the token endpoint's deadline instead of 60 s. */
  timeoutMs?: number;
}

/** A token for `auth`, from `az` or from Entra. */
export async function mintEntraToken(auth: EntraAuth, deps: EntraDeps): Promise<EntraToken> {
  const tenant = entraTenant(auth.tenantId);
  return auth.method === 'default' ? fromAz(tenant, deps) : fromClientSecret(auth, tenant, deps);
}

/**
 * An answer that isn't a token: `az`'s is TOOL_FAILED naming the tool; Entra's own (a client secret's) is IO_ERROR, as
 * no tool ran (reviews of #512, 4 and #514, 1).
 */
const badOutput = (from: 'az' | 'Entra') =>
  from === 'az'
    ? suiteError('TOOL_FAILED', "az's answer wasn't a token", {
        data: { phase: 'token', tool: 'az', reason: 'badOutput' },
      })
    : suiteError('IO_ERROR', "Entra ID's answer wasn't a token", {
        data: { phase: 'token', reason: 'badOutput' },
      });

const sealed = (token: string, expiresAt: number): EntraToken => ({
  kind: 'azureEntra',
  value: seal(token) as Sealed,
  expiresAt,
});

const AzAnswerSchema = z.object({
  accessToken: z.string().max(TOKEN_MAX).regex(JWT),
  expires_on: z.union([z.number(), z.string().regex(/^\d{1,12}$/)]).optional(),
  expiresOn: z.string().max(64).optional(),
});

/** An older CLI's `expiresOn`, "2026-11-03 14:05:09.000000", in local time; null when it isn't one. */
function localTime(text: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d+)?$/.exec(text.trim());
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match.map(Number) as [number, ...number[]];
  const at = new Date(y ?? 0, (mo ?? 1) - 1, d, h, mi, s).getTime();
  return Number.isFinite(at) ? at : null;
}

/** `az account get-access-token --resource-type=oss-rdbms`, with the tenant when there is one. */
async function fromAz(tenant: string | null, deps: EntraDeps): Promise<EntraToken> {
  const az = await deps.az();
  const args = [
    'account',
    'get-access-token',
    '--resource-type=oss-rdbms',
    '--output=json',
    ...(tenant === null ? [] : [`--tenant=${tenant}`]),
  ];
  let stdout: string;
  try {
    stdout = await cloudToolOnce(
      az,
      args,
      { ...deps.oneShot, signal: deps.signal },
      { phase: 'token', timeoutMs: TIMEOUT_MS },
    );
  } catch (error) {
    if (!isSuiteError(error) || error.code !== 'TOOL_FAILED') throw error;
    const data = error.data as { exitCode?: number | null; reason?: string } | undefined;
    if (data?.reason === 'outputCap')
      throw suiteError('TOOL_FAILED', `az printed more than ${ONE_SHOT_OUTPUT_CAP / 1024 / 1024} MiB`, {
        data: { phase: 'token', tool: 'az', reason: 'badOutput' },
      });
    const failure = cloudToolFailed('az', 'token', error.detail ?? '', data?.exitCode ?? null);
    throw suiteError(failure.code, failure.message, { ...failure });
  }
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    throw badOutput('az');
  }
  const parsed = AzAnswerSchema.safeParse(value);
  if (!parsed.success) throw badOutput('az');
  const { accessToken, expires_on: epoch, expiresOn } = parsed.data;
  const now = (deps.now ?? Date.now)();
  const claimed =
    epoch !== undefined ? Number(epoch) * 1000 : expiresOn === undefined ? null : localTime(expiresOn);
  return sealed(accessToken, clampExpiry(claimed, now));
}

const TokenAnswerSchema = z.object({
  access_token: z.string().max(TOKEN_MAX).regex(JWT),
  expires_in: z.union([z.number().int(), z.string().regex(/^\d{1,6}$/)]).optional(),
});
const ErrorAnswerSchema = z.object({ error_description: z.string().max(ANSWER_MAX).optional() });

/** The answer's text, at most ANSWER_MAX bytes; null past it. */
async function answerText(response: Response): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > ANSWER_MAX) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const SECRET_REFUSED_HINT = 'The client secret is wrong or expired.';

/**
 * Entra's refusal: AUTH_FAILED, the identity's (review of #514, 1), with §3.9's reason and hint by its AADSTS code and
 * the codes alone as the detail. No `az` ran, so the data names no tool, and a code `az` would read as "run az login" is
 * the client secret's to fix (review of #512, 4).
 */
function entraRefused(status: number, description: string): Error {
  const codes = [...new Set(description.match(/AADSTS\d{1,10}/g) ?? [])].slice(0, 5);
  const classified = classifyCloudFailure('az', 'token', codes.join(' '));
  const known =
    classified?.reason === 'signInExpired'
      ? { reason: 'denied' as const, hint: SECRET_REFUSED_HINT }
      : classified;
  return suiteError('AUTH_FAILED', `Entra ID sign-in failed (HTTP ${status})`, {
    ...(known ? { hint: known.hint } : {}),
    ...(codes.length > 0 ? { detail: codes.join(', ') } : {}),
    data: { phase: 'token', reason: known?.reason ?? 'exited', status },
  });
}

/** The client credentials grant, POSTed through the gate to the tenant's token endpoint. */
async function fromClientSecret(
  auth: EntraAuth,
  tenant: string | null,
  deps: EntraDeps,
): Promise<EntraToken> {
  if (tenant === null) throw tenantRefused('auth.tenantId');
  const clientId = auth.clientId?.trim() ?? '';
  if (!CLIENT_ID.test(clientId))
    throw suiteError('INVALID_INPUT', 'Entra sign-in with a client secret needs the client id', {
      data: { reason: 'cloudField', problems: [{ field: 'auth.clientId', reason: 'format' }] },
    });
  const secret = await deps.secret();
  if (secret === null || secret === '')
    throw suiteError('SECRET_UNAVAILABLE', 'This connection’s Entra client secret isn’t saved', {
      hint: 'Enter the client secret in the connection’s sign-in settings.',
    });
  const origin = deps.loginOrigin ?? `https://${ENTRA_LOGIN_HOST}`;
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: secret,
    scope: SCOPE,
    grant_type: 'client_credentials',
  });
  // No redirect, and only the connection's own rules: the body holds the secret (§4.2's PR 8 row). Its own deadline,
  // so a token endpoint that never answers can't hold a connect forever (review of #512, 3).
  const deadline = AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS);
  const signal = AbortSignal.any([deps.signal, deadline]);
  let response: Response;
  let text: string | null;
  try {
    response = await deps.gate.fetch(
      `${origin}/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: body.toString(),
        signal,
      },
      deps.purpose,
      { redirect: 'error', ownRulesOnly: true },
    );
    text = await answerText(response);
  } catch (error) {
    if (deps.signal.aborted) throw suiteError('CANCELLED', 'Signing in was cancelled.');
    if (deadline.aborted)
      throw suiteError('TIMEOUT', 'Entra ID didn’t answer the sign-in in time', {
        data: { phase: 'token', reason: 'timeout' },
      });
    throw error;
  }
  if (text === null) throw badOutput('Entra');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  if (!response.ok)
    throw entraRefused(response.status, ErrorAnswerSchema.safeParse(value).data?.error_description ?? '');
  const parsed = TokenAnswerSchema.safeParse(value);
  if (!parsed.success) throw badOutput('Entra');
  const now = (deps.now ?? Date.now)();
  const seconds = parsed.data.expires_in === undefined ? null : Number(parsed.data.expires_in);
  return sealed(parsed.data.access_token, clampExpiry(seconds === null ? null : now + seconds * 1000, now));
}
