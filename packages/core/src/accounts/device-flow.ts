import {
  suiteError,
  toSuiteError,
  type AccountKind,
  type DeviceFlow,
  type SignInState,
} from '@suite/contracts';

import type { Logger } from '../services';
import { num, str, type HostCalls } from './host-calls';
import { isHostPage } from './hosts';
import { hostError } from './http';
import type { Tokens } from './vault';

// Review design §3.2: the OAuth device flow. The core asks the host for a code, the user types it on the host's page,
// and the core polls until the user approves, denies or the code runs out. The device code never leaves here. Review
// Phase 3 plan §3.3.2: GitLab's device authorization grant has its own paths and asks for scope `api`, and answers
// pending and slow_down as RFC 8628 errors (a 400), where GitHub answers them with a 200.

/**
 * Each kind's device-code and token endpoints on the web side, the scope it asks for, and where an OAuth token is
 * revoked at sign-out (GitLab's; GitHub's needs the App's secret, which a desktop app doesn't have).
 */
export const OAUTH_PATHS: Record<
  AccountKind,
  { device: string; token: string; scope: string | null; revoke: string | null }
> = {
  github: { device: '/login/device/code', token: '/login/oauth/access_token', scope: null, revoke: null },
  gitlab: { device: '/oauth/authorize_device', token: '/oauth/token', scope: 'api', revoke: '/oauth/revoke' },
};

export interface DeviceFlowDeps {
  calls: HostCalls;
  logger: Logger;
  now: () => Date;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Tells the asking window. */
  emit: (state: SignInState, extra?: { accountId?: string; error?: unknown }) => void;
  /** Saves the approved sign-in; returns its account id. */
  save: (who: { login: string; name: string | null }, tokens: Tokens) => Promise<string>;
}

export interface FlowStart {
  flowId: string;
  kind: AccountKind;
  host: string;
  clientId: string;
  signal: AbortSignal;
}

/** Asks the host for a code; resolves once polling has started in the background (and calls `end` when it stops). */
export async function startDeviceFlow(
  deps: DeviceFlowDeps,
  start: FlowStart,
  end: () => void,
): Promise<DeviceFlow> {
  const { calls, now } = deps;
  const { flowId, kind, host, clientId, signal } = start;
  const { device, scope } = OAUTH_PATHS[kind];
  const form: Record<string, string> =
    scope === null ? { client_id: clientId } : { client_id: clientId, scope };
  const result = await calls.postForm(flowId, { kind, host }, device, form, signal);
  const answer = result.body as Record<string, unknown> | null;
  const deviceCode = str(answer?.['device_code']);
  const userCode = str(answer?.['user_code']);
  const verificationUri = str(answer?.['verification_uri']);
  if (result.status !== 200) throw hostError(host, result, now(), kind);
  if (deviceCode === null || userCode === null || verificationUri === null)
    throw suiteError('IO_ERROR', `${host} didn't start the sign-in`);
  // The window opens this page for the user: it must be the host's own.
  if (!isHostPage(host, verificationUri, kind))
    throw suiteError('IO_ERROR', `${host} named a sign-in page on another host`);
  const expiresAt = now().getTime() + (num(answer?.['expires_in']) ?? 900) * 1000;
  const interval = Math.max(1, Math.ceil(num(answer?.['interval']) ?? 5));
  void poll(deps, { ...start, deviceCode, interval, expiresAt }).finally(end);
  return {
    flowId,
    userCode,
    verificationUri,
    expiresAt: new Date(expiresAt).toISOString(),
    intervalSeconds: interval,
  };
}

/**
 * An RFC 8628 error code as a host may send it, at most 100 characters of `[a-z_]`; null for anything else, which is
 * then never passed on (security review of #353).
 */
const errorCode = (value: unknown): string | null =>
  typeof value === 'string' && /^[a-z_]{1,100}$/.test(value) ? value : null;

async function poll(
  deps: DeviceFlowDeps,
  flow: FlowStart & { deviceCode: string; interval: number; expiresAt: number },
): Promise<void> {
  const { calls, emit, now, sleep } = deps;
  const { flowId, kind, host, signal } = flow;
  let interval = flow.interval;
  try {
    emit('waiting');
    for (;;) {
      await sleep(interval * 1000, signal);
      if (now().getTime() >= flow.expiresAt) return emit('expired');
      const result = await calls.postForm(
        flowId,
        { kind, host },
        OAUTH_PATHS[kind].token,
        {
          client_id: flow.clientId,
          device_code: flow.deviceCode,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        },
        signal,
      );
      const answer = result.body as { error?: unknown; interval?: unknown } | null;
      const error = errorCode(answer?.error);
      // RFC 8628 §3.5's errors come as a 400 (GitLab) or a 200 (GitHub); any other status is the host failing.
      if (result.status !== 200 && !(result.status === 400 && error !== null))
        throw hostError(host, result, now(), kind, [flow.deviceCode]);
      const tokens = result.status === 200 ? calls.tokensFrom(result.body) : null;
      if (tokens !== null) {
        const { login, name } = await calls.whoAmI(flowId, { kind, host }, tokens.accessToken, signal);
        return emit('done', { accountId: await deps.save({ login, name }, tokens) });
      }
      if (error === 'authorization_pending') continue;
      if (error === 'slow_down') {
        // RFC 8628 §3.5: five seconds more, or longer if the host asks; never less.
        interval = Math.max(interval + 5, Math.ceil(num(answer?.interval) ?? 0));
        emit('slowDown');
        continue;
      }
      if (error === 'expired_token') return emit('expired');
      if (error === 'access_denied') return emit('denied');
      throw suiteError('IO_ERROR', `${host} ended the sign-in`, error === null ? {} : { detail: error });
    }
  } catch (error) {
    if (signal.aborted) return;
    deps.logger.warn('A code-host sign-in failed', { host, code: toSuiteError(error).code });
    emit('failed', { error });
  }
}
