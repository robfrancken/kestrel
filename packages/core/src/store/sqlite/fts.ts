// FTS5 query building for history search (WP 1.7, Review Focus 3). User text is never parsed as FTS syntax: it
// becomes one quoted phrase, so quotes, NEAR, *, -, ^, : and AND/OR/NOT are matched literally. With the trigram
// tokenizer a phrase matches as a case-insensitive substring.

/** The trigram tokenizer needs at least 3 characters to match anything. */
export const MIN_FTS_LENGTH = 3;

/** `text` as a single FTS5 phrase, or null when it is too short for the trigram index (search by scanning instead). */
export function ftsPhrase(text: string): string | null {
  if ([...text].length < MIN_FTS_LENGTH) return null;
  return `"${text.replaceAll('"', '""')}"`;
}
