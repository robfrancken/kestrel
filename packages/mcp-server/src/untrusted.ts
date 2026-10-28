import { randomBytes } from 'node:crypto';

// Plan §3.4.1: every byte read from a database, a capture, a finding or a deploy record reaches the model inside a
// per-response nonce envelope. The payload is JSON on one line with every "<" written as <, so the JSON stays valid
// and no closing tag (or any tag) can appear inside it. Our own lines sit outside.

export interface UntrustedParts {
  /** One fixed line naming the source; names from the store in it go through `plainLabel`. */
  source: string;
  payload: unknown;
  /** One fixed line after the envelope: counts, what was cut. */
  note?: string | null;
}

/** Wraps `payload` in an envelope with a fresh nonce (`nonce` is for tests). */
export function untrusted(parts: UntrustedParts, nonce = randomBytes(16).toString('hex')): string {
  const json = (JSON.stringify(parts.payload) ?? 'null').replaceAll('<', '\\u003c');
  const lines = [parts.source, `<untrusted-data-${nonce}>`, json, `</untrusted-data-${nonce}>`];
  if (parts.note) lines.push(parts.note);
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
