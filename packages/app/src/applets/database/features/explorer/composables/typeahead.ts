// Type-ahead for the tree (WAI-ARIA tree pattern): typed characters build a prefix that selects the next item
// starting with it; a pause starts a new prefix.

/** Returns a finder: (key, labels, current index) → the index to select, or null when nothing matches. */
export function createTypeahead(
  resetMs = 500,
  now: () => number = () => Date.now(),
): (key: string, labels: readonly string[], current: number) => number | null {
  let buffer = '';
  let last = -Infinity;
  return (key, labels, current) => {
    const at = now();
    buffer = at - last > resetMs ? key.toLowerCase() : buffer + key.toLowerCase();
    last = at;
    const count = labels.length;
    if (count === 0) return null;
    // A new prefix looks past the current item; a longer one may stay on it.
    const offset = buffer.length === 1 ? 1 : 0;
    for (let i = 0; i < count; i++) {
      const index = (Math.max(current, 0) + offset + i) % count;
      if (labels[index]?.toLowerCase().startsWith(buffer)) return index;
    }
    return null;
  };
}
