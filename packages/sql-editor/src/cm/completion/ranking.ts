// Completion ranking (WP 1.10 item 5): an exact prefix, then a match at a word boundary, then a fuzzy match.

export type MatchTier = 1 | 2 | 3;

/** Where words start in a name: the first character, after `_`, `.`, `$` or a space, and at a camelCase hump. */
function wordStarts(label: string): number[] {
  const starts = [0];
  for (let i = 1; i < label.length; i++) {
    const previous = label.charAt(i - 1);
    const char = label.charAt(i);
    const afterSeparator = /[_.$\s-]/.test(previous) && !/[_.$\s-]/.test(char);
    const hump = /[a-z0-9]/.test(previous) && /[A-Z]/.test(char);
    if (afterSeparator || hump) starts.push(i);
  }
  return starts;
}

/** Length of the shortest stretch of `label` holding `typed` in order, or null when it doesn't. */
export function fuzzySpan(label: string, typed: string): number | null {
  const lower = label.toLowerCase();
  const query = typed.toLowerCase();
  if (!query) return 0;
  let best: number | null = null;
  for (
    let start = lower.indexOf(query.charAt(0));
    start !== -1;
    start = lower.indexOf(query.charAt(0), start + 1)
  ) {
    let at = start;
    let found = true;
    for (let i = 1; i < query.length; i++) {
      at = lower.indexOf(query.charAt(i), at + 1);
      if (at === -1) {
        found = false;
        break;
      }
    }
    if (!found) break;
    const span = at - start + 1;
    if (best === null || span < best) best = span;
  }
  return best;
}

/** 3: `label` starts with `typed`; 2: a word in it does; 1: it holds `typed`'s letters in order; null: no match. */
export function matchTier(label: string, typed: string): MatchTier | null {
  const lower = label.toLowerCase();
  const query = typed.toLowerCase();
  if (lower.startsWith(query)) return 3;
  if (wordStarts(label).some((start) => lower.startsWith(query, start))) return 2;
  return fuzzySpan(label, typed) === null ? null : 1;
}
