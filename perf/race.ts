// Waiting for whichever of several outcomes comes first (e.g. a grid or the DDL view, PERF-4) without leaving the
// others behind: a waiter that loses and later rejects, as Playwright's do when the app closes, must not become an
// unhandled rejection, which would stop the benchmark worker.

export function firstSettled<T>(waiters: readonly Promise<T>[]): Promise<T> {
  for (const waiter of waiters) waiter.catch(() => undefined);
  return Promise.any(waiters);
}
