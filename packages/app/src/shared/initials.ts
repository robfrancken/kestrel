// A person's initials for an avatar (the hunt of 2026-11-17): the first letters of their name's first two words, or the
// first two letters of a one-word name, in capitals. Letters, not UTF-16 halves: a name's first letter can be any
// character. Only for a name that is known: an avatar without one shows a person icon, never letters made up for it.

/** "Claude Code" → "CC", "Claude" → "CL"; null for a name with no letters at all. */
export function initialsOf(name: string): string | null {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((word) => word !== '');
  const [first, second] = words.map((word) => [...word]);
  if (!first) return null;
  const letters = second ? `${first[0]}${second[0]}` : first.slice(0, 2).join('');
  return letters.toUpperCase();
}
