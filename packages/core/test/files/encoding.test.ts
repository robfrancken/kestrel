import { describe, expect, it } from 'vitest';

import { decode, encode } from '#core/files/encoding';

// Database 1.x §6.3: SQL files keep their encoding and line endings, byte for byte.

const bytes = (...values: number[]) => new Uint8Array(values);
const utf8 = (text: string) => new Uint8Array(Buffer.from(text, 'utf8'));
const utf16le = (text: string) => new Uint8Array(Buffer.from(text, 'utf16le'));
const utf16be = (text: string) => {
  const le = Buffer.from(text, 'utf16le');
  return new Uint8Array(le.swap16());
};
const concat = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));

const BOM8 = bytes(0xef, 0xbb, 0xbf);
const BOM16LE = bytes(0xff, 0xfe);
const BOM16BE = bytes(0xfe, 0xff);

/** `text` as a file in `encoding`, BOM included. */
function file(text: string, encoding: 'utf8' | 'utf8bom' | 'utf16le' | 'utf16be'): Uint8Array {
  if (encoding === 'utf8') return utf8(text);
  if (encoding === 'utf8bom') return concat(BOM8, utf8(text));
  if (encoding === 'utf16le') return concat(BOM16LE, utf16le(text));
  return concat(BOM16BE, utf16be(text));
}

describe('decode and encode', () => {
  const lf = 'select 1;\n-- naïve café ✓ 𝔘\nselect 2;\n';
  const endings = [
    { eol: 'lf', text: lf },
    { eol: 'crlf', text: lf.replaceAll('\n', '\r\n') },
  ] as const;

  for (const encoding of ['utf8', 'utf8bom', 'utf16le', 'utf16be'] as const)
    for (const { eol, text } of endings)
      it(`round-trips ${encoding} with ${eol} byte for byte`, () => {
        const raw = file(text, encoding);
        expect(decode(raw)).toEqual({ text: lf, encoding, eol });
        const encoded = encode(lf, encoding, eol);
        expect(encoded.replaced).toBe(false);
        expect(Buffer.from(encoded.bytes).equals(Buffer.from(raw))).toBe(true);
      });

  it('reads an empty file as UTF-8 with LF', () => {
    expect(decode(bytes())).toEqual({ text: '', encoding: 'utf8', eol: 'lf' });
    expect(encode('', 'utf8', 'lf').bytes).toHaveLength(0);
    expect([...encode('', 'utf8bom', 'lf').bytes]).toEqual([0xef, 0xbb, 0xbf]);
  });

  it('picks the majority of mixed line endings, CRLF only when it outnumbers LF', () => {
    expect(decode(utf8('a\r\nb\r\nc\nd'))).toMatchObject({ text: 'a\nb\nc\nd', eol: 'crlf' });
    expect(decode(utf8('a\r\nb\nc\nd'))).toMatchObject({ text: 'a\nb\nc\nd', eol: 'lf' });
    expect(decode(utf8('a\r\nb\nc'))).toMatchObject({ eol: 'lf' });
    // Saving normalises to the majority.
    expect(Buffer.from(encode('a\nb\nc\nd', 'utf8', 'crlf').bytes).toString()).toBe('a\r\nb\r\nc\r\nd');
  });

  it('refuses bytes that are not UTF-8 (Latin-1) as encoding', () => {
    expect(decode(bytes(0x73, 0x65, 0x6c, 0xe9, 0x63, 0x74))).toEqual({ reason: 'encoding' });
    expect(decode(concat(BOM8, bytes(0xe9)))).toEqual({ reason: 'encoding' });
  });

  it('refuses a NUL in the first 8 kB of a non-UTF-16 file as binary', () => {
    expect(decode(bytes(0x73, 0x00, 0x6c))).toEqual({ reason: 'binary' });
    expect(decode(concat(utf8('x'.repeat(8 * 1024 - 1)), bytes(0x00)))).toEqual({ reason: 'binary' });
    // Past the first 8 kB a NUL is text (a valid UTF-8 code point).
    expect(decode(concat(utf8('x'.repeat(8 * 1024)), bytes(0x00)))).toMatchObject({ encoding: 'utf8' });
    // UTF-16 text is full of NUL bytes and is not binary.
    expect(decode(concat(BOM16LE, utf16le('select')))).toMatchObject({ text: 'select', encoding: 'utf16le' });
  });

  it('refuses broken UTF-16 (an odd byte count) as encoding', () => {
    expect(decode(concat(BOM16LE, bytes(0x41, 0x00, 0x42)))).toEqual({ reason: 'encoding' });
  });

  it('keeps a BOM-like character after the BOM as text', () => {
    expect(decode(concat(BOM8, BOM8, utf8('a')))).toMatchObject({ text: '﻿a', encoding: 'utf8bom' });
  });

  it('writes lone surrogates as U+FFFD and says so', () => {
    const lone = 'a\uD800b\uDC00c🙂';
    const encoded = encode(lone, 'utf8', 'lf');
    expect(encoded.replaced).toBe(true);
    expect(Buffer.from(encoded.bytes).toString('utf8')).toBe('a�b�c🙂');
    const be = encode(lone, 'utf16be', 'lf');
    expect(decode(be.bytes)).toMatchObject({ text: 'a�b�c🙂', encoding: 'utf16be' });
  });
});
