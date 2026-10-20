import type { SqlFileEncoding, SqlFileEol } from '@suite/contracts';

// Database 1.x §6.3: a SQL file's encoding comes from its BOM (UTF-8, UTF-16 LE/BE), else it must be strict UTF-8.
// Line endings are the majority's; the text is normalised to \n and written back with the file's own endings.

const BOMS: readonly { encoding: Exclude<SqlFileEncoding, 'utf8'>; bytes: readonly number[] }[] = [
  { encoding: 'utf8bom', bytes: [0xef, 0xbb, 0xbf] },
  { encoding: 'utf16le', bytes: [0xff, 0xfe] },
  { encoding: 'utf16be', bytes: [0xfe, 0xff] },
];

/** A NUL in this many leading bytes of a non-UTF-16 file means binary content. */
const BINARY_SNIFF_BYTES = 8 * 1024;

const startsWith = (bytes: Uint8Array, prefix: readonly number[]) =>
  bytes.length >= prefix.length && prefix.every((value, index) => bytes[index] === value);

/** UTF-16 BE as LE (a copy with each byte pair swapped). */
function swapPairs(bytes: Uint8Array): Uint8Array {
  const swapped = new Uint8Array(bytes.length);
  for (let index = 0; index + 1 < bytes.length; index += 2) {
    swapped[index] = bytes[index + 1]!;
    swapped[index + 1] = bytes[index]!;
  }
  return swapped;
}

/** Strict decoding: invalid bytes, an odd UTF-16 byte count or a lone surrogate give null. */
function strict(label: 'utf-8' | 'utf-16le', bytes: Uint8Array): string | null {
  if (label === 'utf-16le' && bytes.length % 2 !== 0) return null;
  try {
    return new TextDecoder(label, { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** `crlf` when CRLF lines outnumber LF-only lines. */
function lineEndings(text: string): SqlFileEol {
  const crlf = text.match(/\r\n/g)?.length ?? 0;
  const lf = (text.match(/\n/g)?.length ?? 0) - crlf;
  return crlf > lf ? 'crlf' : 'lf';
}

export function decode(
  bytes: Uint8Array,
): { text: string; encoding: SqlFileEncoding; eol: SqlFileEol } | { reason: 'binary' | 'encoding' } {
  const bom = BOMS.find((candidate) => startsWith(bytes, candidate.bytes));
  const encoding: SqlFileEncoding = bom?.encoding ?? 'utf8';
  const body = bom === undefined ? bytes : bytes.subarray(bom.bytes.length);
  const utf16 = encoding === 'utf16le' || encoding === 'utf16be';
  if (!utf16 && body.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return { reason: 'binary' };
  const text = utf16
    ? strict('utf-16le', encoding === 'utf16be' ? swapPairs(body) : body)
    : strict('utf-8', body);
  if (text === null) return { reason: 'encoding' };
  return { text: text.replace(/\r\n/g, '\n'), encoding, eol: lineEndings(text) };
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** The text in the file's line endings and encoding, BOM included; lone surrogates become U+FFFD (`replaced`). */
export function encode(
  text: string,
  encoding: SqlFileEncoding,
  eol: SqlFileEol,
): { bytes: Uint8Array; replaced: boolean } {
  const wellFormed = text.replace(LONE_SURROGATE, '�');
  const ended = eol === 'crlf' ? wellFormed.replace(/\r?\n/g, '\r\n') : wellFormed;
  const bom = BOMS.find((candidate) => candidate.encoding === encoding)?.bytes ?? [];
  const body =
    encoding === 'utf8' || encoding === 'utf8bom'
      ? new TextEncoder().encode(ended)
      : new Uint8Array(Buffer.from(ended, 'utf16le'));
  const bytes = new Uint8Array(bom.length + body.length);
  bytes.set(bom);
  bytes.set(encoding === 'utf16be' ? swapPairs(body) : body, bom.length);
  return { bytes, replaced: wellFormed !== text };
}
