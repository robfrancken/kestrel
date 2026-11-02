// Text another session wrote (WP 5.10 plan §3): its statement, its user, its client. Bidi controls could reorder what
// the app shows around it, and other control characters hide in it, so they show as escapes (`\u{202E}`). Tabs and
// line breaks stay as they are. The safety feature's confirmation and the server activity tab both show such text.
// Zero-width characters show too, so two names that look the same can be told apart; the cost is that an emoji
// sequence or a script that joins with them (U+200C, U+200D) shows their escapes. Callers only display the result:
// what is compared or sent back is the text itself.

/** Bidi marks, embeddings, overrides and isolates. */
const BIDI = new Set([
  0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
]);

/** Zero-width space, non-joiner and joiner, the word joiner, and the byte order mark (zero-width no-break space). */
const ZERO_WIDTH = new Set([0x200b, 0x200c, 0x200d, 0x2060, 0xfeff]);

const shownAsEscape = (code: number): boolean =>
  (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
  (code >= 0x7f && code <= 0x9f) ||
  BIDI.has(code) ||
  ZERO_WIDTH.has(code);

export function visibleControls(text: string): string {
  let shown = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    shown += shownAsEscape(code) ? `\\u{${code.toString(16).toUpperCase().padStart(4, '0')}}` : char;
  }
  return shown;
}
