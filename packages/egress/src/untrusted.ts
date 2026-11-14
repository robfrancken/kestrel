import { randomBytes } from 'node:crypto';

// The untrusted-content envelope (WP 5.18 plan §3.4.1; shared with WP 5.16's AI context, plan §3.3.3): every byte read
// from a database, a capture, a finding or a deploy record reaches a model inside a per-response nonce envelope. The payload is JSON on one line with every "<" written as \u003c, so the JSON stays
// valid and no closing tag (or any tag) can appear inside it. Format characters (bidi overrides, zero-width marks, the
// Unicode tags of ASCII smuggling) and the line and paragraph separators are written as \uXXXX too, so nothing in the
// data reaches the model unseen (review of #435). Our own lines sit outside.

/**
 * The most data one result carries, in UTF-8 bytes after escaping. The rest is cut, and a line after the envelope says
 * so (review of #425).
 */
export const RESULT_DATA_MAX_BYTES = 2 * 1024 * 1024;

/** `json` cut to RESULT_DATA_MAX_BYTES in UTF-8, at a character boundary; null when it fits. */
function capped(json: string): string | null {
  const bytes = Buffer.from(json, 'utf8');
  if (bytes.length <= RESULT_DATA_MAX_BYTES) return null;
  let end = RESULT_DATA_MAX_BYTES;
  // Back off continuation bytes (10xxxxxx), so no character is split.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString('utf8');
}

export interface UntrustedParts {
  /** One fixed line naming the source; names from the store in it go through `plainLabel`. */
  source: string;
  payload: unknown;
  /** One fixed line after the envelope: counts, what was cut. */
  note?: string | null;
  /** What to ask for instead when the data passes RESULT_DATA_MAX_BYTES; fewer rows or columns by default. */
  whenCut?: string;
}

/** What the payload's JSON writes as escapes. */
const ESCAPED = /[<\p{Cf}\u2028\u2029]/gu;

/** A character as JSON's \uXXXX, each UTF-16 unit of it (U+E0041 is \udb40\udc41). */
const escaped = (character: string): string =>
  Array.from(
    { length: character.length },
    (_, at) => `\\u${character.charCodeAt(at).toString(16).padStart(4, '0')}`,
  ).join('');

/** Wraps `payload` in an envelope with a fresh nonce (`nonce` is for tests). */
export function untrusted(parts: UntrustedParts, nonce = randomBytes(16).toString('hex')): string {
  const json = (JSON.stringify(parts.payload) ?? 'null').replace(ESCAPED, escaped);
  const cut = capped(json);
  const lines = [parts.source, `<untrusted-data-${nonce}>`, cut ?? json, `</untrusted-data-${nonce}>`];
  if (parts.note) lines.push(parts.note);
  if (cut !== null)
    lines.push(`The data was cut at 2 MiB: ${parts.whenCut ?? 'ask for fewer rows or columns'}.`);
  return lines.join('\n');
}

// Control and format characters (newlines, bidi overrides, zero-width marks), which could break a line or hide text.
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;

/**
 * A name from the store or a client, made safe to show in one of our own lines: control and format characters removed,
 * "<" replaced so it can't open a tag, and cut to `max` UTF-16 units without splitting a surrogate pair.
 */
export function plainLabel(text: string, max = 64): string {
  const clean = text.replace(INVISIBLE, '').replaceAll('<', '‹');
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}
