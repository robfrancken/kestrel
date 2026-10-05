// Fuzzy matching for the command palette: every query character, in order, case-insensitively. Prefix and
// contiguous matches score higher; shorter targets win ties.

export interface FuzzyMatch {
  score: number;
  /** Matched character indexes in the target, for highlighting. */
  indexes: number[];
}

export function fuzzyMatch(target: string, query: string): FuzzyMatch | null {
  const needle = query.trim().toLowerCase();
  if (needle === '') return { score: 0, indexes: [] };
  const haystack = target.toLowerCase();
  const indexes: number[] = [];
  let from = 0;
  for (const ch of needle) {
    if (ch === ' ') continue;
    const at = haystack.indexOf(ch, from);
    if (at < 0) return null;
    indexes.push(at);
    from = at + 1;
  }
  let score = 1000 - target.length;
  if (haystack.startsWith(needle)) score += 500;
  else if (haystack.includes(needle)) score += 250;
  for (let i = 1; i < indexes.length; i++) if (indexes[i] === (indexes[i - 1] ?? -2) + 1) score += 10;
  for (const at of indexes) if (at === 0 || haystack[at - 1] === ' ' || haystack[at - 1] === '.') score += 5;
  return { score, indexes };
}
