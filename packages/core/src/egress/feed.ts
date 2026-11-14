import { isSuiteError, suiteError, SuiteErrorException, type EgressPurpose } from '@suite/contracts';
import type { EgressGate } from '@suite/egress';

import { networkError, readText } from './http';

// The public data feeds' requests (monitor applet design §4.15: endoflife.date for WP 16.12, OSV for WP 16.11). A run
// of requests is admitted by a one-off rule for the feed's host alone, which ends with the run: the core has no hook on
// a setting change, so a rule held while a setting is on could outlive it. The caller checks its setting before each
// request. A request is admitted by that rule only and follows no redirect (the plugin registry's way); its answer is
// read up to a cap. Failures carry a code and fixed words naming the host: never the URL, never the answer.

const PORT = 443;
/** Without a Retry-After, how long a 429 asks to wait. */
const RETRY_DEFAULT_MS = 60_000;

export interface FeedCall {
  host: string;
  purpose: EgressPurpose;
  timeoutMs: number;
}

/** Runs `run` under a rule for `host`:443 alone, revoked when it ends and expiring after `maxMs` whatever happens. */
export async function withFeedRule<T>(
  gate: Pick<EgressGate, 'allow'>,
  call: Pick<FeedCall, 'host' | 'purpose'>,
  maxMs: number,
  run: () => Promise<T>,
): Promise<T> {
  const rule = gate.allow({
    host: call.host,
    port: PORT,
    protocol: 'https',
    purpose: call.purpose,
    // The gate's own clock decides when a rule expires, so it is set from the real time.
    expiresAt: new Date(Date.now() + maxMs).toISOString(),
  });
  try {
    return await run();
  } finally {
    rule.revoke();
  }
}

/** A failure as a SuiteError naming the host: cancelled, timed out, the gate's own, or the network's. */
function failure(
  error: unknown,
  signal: AbortSignal,
  stop: AbortSignal,
  call: FeedCall,
  url: string,
): SuiteErrorException {
  if (signal.aborted) return suiteError('CANCELLED', `The request to ${call.host} was cancelled.`);
  if (stop.aborted)
    return suiteError('TIMEOUT', `${call.host} didn’t answer within ${call.timeoutMs / 1000} s.`, {
      retryable: true,
    });
  // The gate's own refusal, as it threw it; a plain one (from a seam) as an exception like the rest.
  if (isSuiteError(error))
    return error instanceof SuiteErrorException ? error : new SuiteErrorException(error);
  return networkError(error, call.host, url);
}

/** RATE_LIMITED, with when to try again from Retry-After (seconds or a date). */
function rateLimited(response: Response, host: string): SuiteErrorException {
  const header = response.headers.get('retry-after') ?? '';
  const wait = /^\d{1,6}$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return suiteError('RATE_LIMITED', `${host} asked to wait before the next request.`, {
    retryable: true,
    data: { resetAt: new Date(Date.now() + (wait > 0 ? wait : RETRY_DEFAULT_MS)).toISOString() },
  });
}

/** The request under `stop` (the caller's signal and the timeout): the 200 answer, or null for a 404. */
async function request(
  gate: Pick<EgressGate, 'fetch'>,
  url: string,
  init: Omit<RequestInit, 'signal' | 'redirect'>,
  call: FeedCall,
  signal: AbortSignal,
  stop: AbortSignal,
): Promise<Response | null> {
  let response: Response;
  try {
    response = await gate.fetch(url, { ...init, signal: stop }, call.purpose, {
      redirect: 'error',
      ownRulesOnly: true,
    });
  } catch (error) {
    throw failure(error, signal, stop, call, url);
  }
  if (response.status === 200) return response;
  await response.body?.cancel().catch(() => undefined);
  if (response.status === 404) return null;
  if (response.status === 429) throw rateLimited(response, call.host);
  throw suiteError('IO_ERROR', `${call.host} answered ${response.status}.`, {
    retryable: response.status >= 500,
  });
}

const stopOf = (signal: AbortSignal, call: FeedCall): AbortSignal =>
  AbortSignal.any([signal, AbortSignal.timeout(call.timeoutMs)]);

/**
 * A feed's 200 answer, its body unread (the timeout covers reading it too); null for a 404. 429 is RATE_LIMITED, any
 * other status IO_ERROR, each with the body cancelled unread.
 */
export function feedResponse(
  gate: Pick<EgressGate, 'fetch'>,
  url: string,
  init: Omit<RequestInit, 'signal' | 'redirect'>,
  call: FeedCall,
  signal: AbortSignal,
): Promise<Response | null> {
  return request(gate, url, init, call, signal, stopOf(signal, call));
}

/** A feed's 200 answer as text, read up to `maxBytes` (IO_ERROR past it); null for a 404. */
export async function feedText(
  gate: Pick<EgressGate, 'fetch'>,
  url: string,
  init: Omit<RequestInit, 'signal' | 'redirect'>,
  call: FeedCall & { maxBytes: number },
  signal: AbortSignal,
): Promise<string | null> {
  const stop = stopOf(signal, call);
  const response = await request(gate, url, init, call, signal, stop);
  if (response === null) return null;
  try {
    return await readText(response, call.host, call.maxBytes);
  } catch (error) {
    throw failure(error, signal, stop, call, url);
  }
}
