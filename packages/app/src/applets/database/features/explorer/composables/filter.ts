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
