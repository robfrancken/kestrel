// The filter box's matching (WP 2.1 item 3): case-insensitive substring over loaded names, with the matched
// character indexes for highlighting. Linear in the number of names, so 10,000 names filter in a few ms.

/** Matched character indexes in `name`, or null. */
export type Matcher = (name: string) => number[] | null;

export function substringMatcher(text: string): Matcher | null {
  const needle = text.trim().toLowerCase();
  if (needle === '') return null;
  return (name) => {
    const at = name.toLowerCase().indexOf(needle);
    return at < 0 ? null : Array.from({ length: needle.length }, (_, i) => at + i);
  };
}

/** Splits a name into plain and highlighted runs. */
export function highlightRuns(name: string, indexes: readonly number[]): { text: string; mark: boolean }[] {
  if (indexes.length === 0) return [{ text: name, mark: false }];
  const marked = new Set(indexes);
  const runs: { text: string; mark: boolean }[] = [];
  for (let i = 0; i < name.length; i++) {
    const mark = marked.has(i);
    const lastRun = runs.at(-1);
    if (lastRun && lastRun.mark === mark) lastRun.text += name[i] ?? '';
    else runs.push({ text: name[i] ?? '', mark });
  }
  return runs;
}

/**
 * Runs `search` 100 ms after the last change (spec 03 §12). A newer text aborts the request in flight, and a
 * response that arrives after a newer text was set is dropped, so stale results never replace fresh ones.
 */
export function createDebouncedSearch<T>(
  search: (text: string, signal: AbortSignal) => Promise<T>,
  apply: (result: T | null) => void,
  delayMs = 100,
): { set(text: string): void; dispose(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let controller: AbortController | null = null;
  const cancel = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    controller?.abort();
    controller = null;
  };
  return {
    set(text) {
      cancel();
      if (text.trim() === '') {
        apply(null);
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        const mine = new AbortController();
        controller = mine;
        search(text, mine.signal).then(
          (result) => {
            if (!mine.signal.aborted) apply(result);
          },
          () => undefined,
        );
      }, delayMs);
    },
    dispose: cancel,
  };
}

/** At most this many unloaded scopes load for one filter text (#72): a short filter can hit every schema. */
export const MAX_FILTER_LOADS = 8;

/**
 * The unloaded scopes a filter should load: those with schema.search hits, in hit order, skipping scopes already
 * loading, up to `max`.
 */
export function scopesToLoad(
  hitKeys: readonly string[],
  unloaded: ReadonlySet<string>,
  loading: ReadonlySet<string>,
  max = MAX_FILTER_LOADS,
): string[] {
  const out: string[] = [];
  for (const key of hitKeys) {
    if (out.length >= max) break;
    if (unloaded.has(key) && !loading.has(key) && !out.includes(key)) out.push(key);
  }
  return out;
}
