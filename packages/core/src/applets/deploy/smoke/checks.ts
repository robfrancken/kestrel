import type { DeploySmokeCheck, SmokeCheckResult } from '@suite/contracts';

import { blankResult } from './evaluate';

// Deploy Phase 4 plan §3.1.2 (DEPLOY-38): a smoke run's checks, one at a time, each within its own time and all within
// the run's. A check past its time is aborted and errors with `timeout`, or with `outOfTime` when the run's time cut it
// short; the checks that never started are skipped with `outOfTime`. A check that throws errors with `failed`, and the
// rest still run.

export interface SmokeTiming {
  /** Each check's time. */
  checkMs: number;
  /** The whole run's. */
  runMs: number;
}

export const SMOKE_TIMING: SmokeTiming = { checkMs: 30_000, runMs: 180_000 };

/** Runs one check; `signal` aborts once its time is up, and the check stops what it started. */
export type RunCheck = (check: DeploySmokeCheck, signal: AbortSignal) => Promise<SmokeCheckResult>;

/** Every check's result in order; `onResult` hears the results so far after each one. */
export async function runChecks(
  checks: readonly DeploySmokeCheck[],
  runOne: RunCheck,
  options: {
    timing: SmokeTiming;
    signal: AbortSignal;
    onResult?: (results: readonly SmokeCheckResult[]) => void;
  },
): Promise<SmokeCheckResult[]> {
  const { timing, signal, onResult } = options;
  const deadline = Date.now() + timing.runMs;
  const results: SmokeCheckResult[] = [];
  for (const check of checks) {
    const left = deadline - Date.now();
    results.push(
      left <= 0 || signal.aborted
        ? blankResult(check, 'skipped', 'outOfTime', null)
        : await runTimed(check, runOne, Math.min(timing.checkMs, left), left < timing.checkMs, signal),
    );
    onResult?.(results);
  }
  return results;
}

/** One check within `ms`: aborted past it, with `timeout`, or `outOfTime` when the run's time set `ms`. */
async function runTimed(
  check: DeploySmokeCheck,
  runOne: RunCheck,
  ms: number,
  runsOut: boolean,
  outer: AbortSignal,
): Promise<SmokeCheckResult> {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  outer.addEventListener('abort', abort, { once: true });
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<SmokeCheckResult>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(blankResult(check, 'error', runsOut ? 'outOfTime' : 'timeout', Date.now() - started));
    }, ms);
  });
  try {
    return await Promise.race([
      runOne(check, controller.signal).catch(() =>
        blankResult(check, 'error', 'failed', Date.now() - started),
      ),
      late,
    ]);
  } finally {
    clearTimeout(timer);
    outer.removeEventListener('abort', abort);
  }
}
