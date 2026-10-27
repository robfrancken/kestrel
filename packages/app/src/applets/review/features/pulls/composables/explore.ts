import type { ExploreState } from '@suite/contracts';

// An exploratory session's timer as the panel shows it (review Phase 3 plan §3.2.1): the core keeps the state, so two
// windows agree; the panel counts on from it each second. Past the time box it keeps counting, and says by how much.

/** The time spent so far, in milliseconds: what was counted, plus the run since `runningSince`. */
export function elapsedOf(state: Pick<ExploreState, 'elapsedMs' | 'runningSince'>, now: number): number {
  const since = state.runningSince === null ? Number.NaN : Date.parse(state.runningSince);
  return state.elapsedMs + (Number.isNaN(since) ? 0 : Math.max(0, now - since));
}

/** A duration as the timer shows it: `m:ss`. */
export function clockText(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** `m:ss` spent, and the whole minutes past the time box once it is up (null before). */
export function timerText(
  state: Pick<ExploreState, 'elapsedMs' | 'runningSince' | 'minutes'>,
  now: number,
): { shown: string; over: number | null } {
  const elapsed = elapsedOf(state, now);
  const box = state.minutes * 60_000;
  return { shown: clockText(elapsed), over: elapsed >= box ? Math.floor((elapsed - box) / 60_000) : null };
}
