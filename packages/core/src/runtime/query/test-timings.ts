// Test builds only (SUITE_TEST=1; WP 3.3, PERF-3 in 04 §6): when each statement's query.resultOpened went out and
// when its first rows came from the driver, as wall-clock milliseconds the benchmark can compare with the
// renderer's `grid-first-rows` mark. Off unless core-entry enables it; the runner's calls are then no-ops.

export interface QueryTiming {
  runId: string;
  statementIndex: number;
  resultOpenedAt: number;
  firstRowsAt: number | null;
}

let timings: QueryTiming[] | null = null;
let limit = 100;

/** Wall-clock time with sub-millisecond resolution, comparable with `performance.timeOrigin` in a renderer. */
const now = (): number => performance.timeOrigin + performance.now();

export function enableQueryTimings(options: { limit?: number } = {}): void {
  timings = [];
  limit = options.limit ?? 100;
}

export function disableQueryTimings(): void {
  timings = null;
}

/** The most recent statements' timings, oldest first; null when not enabled. */
export function queryTimings(): QueryTiming[] | null {
  return timings ? timings.map((timing) => ({ ...timing })) : null;
}

export function markResultOpened(runId: string, statementIndex: number): void {
  if (!timings) return;
  timings.push({ runId, statementIndex, resultOpenedAt: now(), firstRowsAt: null });
  if (timings.length > limit) timings.splice(0, timings.length - limit);
}

/** `at`: when the rows came, if earlier than now (they arrived while the result waited to open). */
export function markFirstRows(runId: string, statementIndex: number, at?: number): void {
  const timing = timings?.findLast((t) => t.runId === runId && t.statementIndex === statementIndex);
  if (timing && timing.firstRowsAt === null) timing.firstRowsAt = at ?? now();
}
