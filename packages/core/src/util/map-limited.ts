// A task over many items with a bound on how many run at once: the review applet's reads (review Phase 3 plan §3.4)
// and the monitor applet's OSV requests (monitor applet design §4.6 steps 4–5).

/**
 * `task` over `items`, at most `limit` at a time, the results in the items' order. The first failure stops them all:
 * no worker starts another item, and the signal each task was given aborts, so reads in flight end too (security
 * review of #356). A task may also end the run early by throwing.
 */
export async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, signal: AbortSignal) => Promise<R>,
  signal: AbortSignal,
): Promise<R[]> {
  const stop = new AbortController();
  const shared = AbortSignal.any([signal, stop.signal]);
  const results: R[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length && !shared.aborted) {
      const index = next++;
      try {
        results[index] = await task(items[index]!, shared);
      } catch (error) {
        stop.abort();
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
