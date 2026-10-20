import { suiteError, toSuiteError, type DeviceFlow, type SignInState } from '@suite/contracts';

import type { Logger } from '../services';
import { num, str, type HostCalls } from './host-calls';
import { isHostPage } from './hosts';
import { hostError } from './http';
import type { Tokens } from './vault';

// Review design §3.2: the OAuth device flow. The core asks the host for a code, the user types it on the host's page,
// and the core polls until the user approves, denies or the code runs out. The device code never leaves here.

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
  const { flowId, host, clientId, signal } = start;
  const result = await calls.postForm(flowId, host, '/login/device/code', { client_id: clientId }, signal);
  const answer = result.body as Record<string, unknown> | null;
  const deviceCode = str(answer?.['device_code']);
  const userCode = str(answer?.['user_code']);
  const verificationUri = str(answer?.['verification_uri']);
  if (result.status !== 200) throw hostError(host, result, now());
  if (deviceCode === null || userCode === null || verificationUri === null)
    throw suiteError('IO_ERROR', `${host} didn't start the sign-in`);
  // The window opens this page for the user: it must be the host's own.
  if (!isHostPage(host, verificationUri))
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

async function poll(
  deps: DeviceFlowDeps,
  flow: FlowStart & { deviceCode: string; interval: number; expiresAt: number },
): Promise<void> {
  const { calls, emit, now, sleep } = deps;
  const { flowId, host, signal } = flow;
  let interval = flow.interval;
  try {
    emit('waiting');
    for (;;) {
      await sleep(interval * 1000, signal);
      if (now().getTime() >= flow.expiresAt) return emit('expired');
      const result = await calls.postForm(
        flowId,
        host,
        '/login/oauth/access_token',
        {
          client_id: flow.clientId,
          device_code: flow.deviceCode,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        },
        signal,
      );
      if (result.status !== 200) throw hostError(host, result, now());
      const tokens = calls.tokensFrom(result.body);
      if (tokens !== null) {
        const who = await calls.whoAmI(flowId, host, tokens.accessToken, signal);
        return emit('done', { accountId: await deps.save(who, tokens) });
      }
      const answer = result.body as { error?: unknown; interval?: unknown } | null;
      const error = str(answer?.error);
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
