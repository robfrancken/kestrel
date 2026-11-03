// Text another session wrote (WP 5.10 plan §3): its statement, its user, its client. Bidi controls could reorder what
// the app shows around it, and other control characters hide in it, so they show as escapes (`\u{202E}`). Tabs and
// line breaks stay as they are. The safety feature's confirmation and the server activity tab both show such text.
// Zero-width characters show too, so two names that look the same can be told apart (`ad\u{200D}min`), except where
// real text needs them: a joiner inside an emoji sequence, and a zero-width space, non-joiner or joiner between two
// letters of a script that shapes or breaks words with them (Persian, Devanagari, Thai). Callers only display the
// result: what is compared or sent back is the text itself.

/** Bidi marks, embeddings, overrides and isolates. */
const BIDI = new Set([
  0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
]);

/** The word joiner and the byte order mark (zero-width no-break space): no text needs them shown as nothing. */
const ZERO_WIDTH = new Set([0x2060, 0xfeff]);

/** Zero-width space, non-joiner and joiner: kept only between the characters that use them (`keptJoiner`). */
const ZWSP = 0x200b;
const ZWNJ = 0x200c;
const ZWJ = 0x200d;

const EMOJI = /^\p{Extended_Pictographic}$/u;
const EMOJI_BEFORE_JOINER = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{FE0F}]$/u;
const LETTER_OR_MARK = /^[\p{L}\p{M}]$/u;
const LOOKALIKE_SCRIPT = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]$/u;
const MARK = /^\p{M}$/u;
const NO_SCRIPT_OF_ITS_OWN = /^[\p{Script=Inherited}\p{Script=Common}]$/u;
/** A combining accent (U+0301): it takes the script of the letter it sits on. */
const isAccent = (char: string): boolean => MARK.test(char) && NO_SCRIPT_OF_ITS_OWN.test(char);

const shownAsEscape = (code: number): boolean =>
  (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
  (code >= 0x7f && code <= 0x9f) ||
  BIDI.has(code) ||
  ZERO_WIDTH.has(code);

/** A letter or mark of a script that can't pass for Latin; a combining accent counts as the letter it sits on. */
function joinsScript(chars: readonly string[], index: number, step: -1 | 1): boolean {
  for (let i = index; i >= 0 && i < chars.length; i += step) {
    const char = chars[i] ?? '';
    if (!LETTER_OR_MARK.test(char) || LOOKALIKE_SCRIPT.test(char)) return false;
    // An accent after the joiner has no letter of its own on that side, so only the side before looks through it.
    if (!isAccent(char)) return true;
    if (step === 1) return false;
  }
  return false;
}

/** A zero-width space, non-joiner or joiner that real text needs where it stands. */
function keptJoiner(chars: readonly string[], index: number, code: number): boolean {
  const before = chars[index - 1] ?? '';
  const after = chars[index + 1] ?? '';
  if (code === ZWJ && EMOJI_BEFORE_JOINER.test(before) && EMOJI.test(after)) return true;
  return joinsScript(chars, index - 1, -1) && joinsScript(chars, index + 1, 1);
}

export function visibleControls(text: string): string {
  const chars = Array.from(text);
  return chars
    .map((char, index) => {
      const code = char.codePointAt(0) ?? 0;
      const joiner = code === ZWSP || code === ZWNJ || code === ZWJ;
      const escaped = joiner ? !keptJoiner(chars, index, code) : shownAsEscape(code);
      return escaped ? `\\u{${code.toString(16).toUpperCase().padStart(4, '0')}}` : char;
    })
    .join('');
}
