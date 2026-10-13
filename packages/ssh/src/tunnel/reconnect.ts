import { suiteError, isSuiteError } from '@suite/contracts';

// Reconnecting a dropped chain (spec 01 §4.8): exponential backoff from 1 s up to 30 s, with jitter so that many
// tunnels dropped by the same outage do not reconnect in lockstep.

const INITIAL_MS = 1_000;
const MAX_MS = 30_000;
/** Each delay is shortened by up to this fraction, at random. */
const JITTER = 0.2;

/** The wait before reconnect attempt `attempt` (1-based). */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(MAX_MS, INITIAL_MS * 2 ** Math.max(0, attempt - 1));
  return Math.round(base * (1 - JITTER * random()));
}

const cancelled = () => suiteError('CANCELLED', 'Reconnecting was cancelled');

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(cancelled());
    const onAbort = () => {
      clearTimeout(timer);
      reject(cancelled());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Errors worth another attempt: retryable SuiteErrors (network trouble), and anything unexpected. */
const isRetryable = (error: unknown) => (isSuiteError(error) ? error.retryable : true);

export interface RetryOptions {
  signal: AbortSignal;
  random?: () => number;
  /** Called before each wait, with the attempt about to be made and the delay before it. */
  onRetry?: (attempt: number, delayMs: number) => void;
}

/** Waits, attempts, and repeats with growing delays until an attempt succeeds, fails for good, or is aborted. */
export async function retryWithBackoff<T>(
  attempt: (n: number) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  for (let n = 1; ; n += 1) {
    const delay = backoffDelay(n, options.random);
    options.onRetry?.(n, delay);
    await sleep(delay, options.signal);
    try {
      return await attempt(n);
    } catch (error) {
      if (options.signal.aborted) throw cancelled();
      if (!isRetryable(error)) throw error;
    }
  }
}
