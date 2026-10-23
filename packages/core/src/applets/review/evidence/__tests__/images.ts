import { readFileSync } from 'node:fs';
import path from 'node:path';
import { crc32 } from 'node:zlib';

// The evidence tests' images: real files from macOS's sips and libwebp's cwebp in test/fixtures/review-evidence (see
// its README), and helpers that take them apart or build the crafted ones: PNG chunks with their CRCs, JPEG segments,
// WebP chunks.

const FIXTURES = path.resolve(import.meta.dirname, '../../../../../test/fixtures/review-evidence');

export const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(path.join(FIXTURES, name)));

export const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

const ascii = (bytes: Uint8Array, at: number, length: number): string =>
  Buffer.from(bytes.subarray(at, at + length)).toString('latin1');

export const concat = (...parts: Uint8Array[]): Uint8Array => new Uint8Array(Buffer.concat(parts));

/** A PNG chunk: length, type, data and the CRC of type and data. */
export function pngChunk(type: string, data: Uint8Array | string): Uint8Array {
  const body = concat(
    Buffer.from(type, 'latin1'),
    typeof data === 'string' ? Buffer.from(data, 'latin1') : data,
  );
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(body.length - 4, 0);
  out.set(body, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return new Uint8Array(out);
}

/** A PNG's chunks after its signature, each with its type and its bytes (length to CRC). */
export function pngChunks(png: Uint8Array): { type: string; bytes: Uint8Array }[] {
  const chunks: { type: string; bytes: Uint8Array }[] = [];
  for (let at = 8; at < png.length;) {
    const end = at + 12 + Buffer.from(png).readUInt32BE(at);
    chunks.push({ type: ascii(png, at + 4, 4), bytes: png.subarray(at, end) });
    at = end;
  }
  return chunks;
}

/** The PNG rebuilt from its signature and these chunks. */
export const pngOf = (png: Uint8Array, chunks: readonly Uint8Array[]): Uint8Array =>
  concat(png.subarray(0, 8), ...chunks);

/** `png` with `extra` chunks right after IHDR. */
export function withPngChunks(png: Uint8Array, extra: readonly Uint8Array[]): Uint8Array {
  const [ihdr, ...rest] = pngChunks(png);
  return pngOf(png, [ihdr!.bytes, ...extra, ...rest.map((chunk) => chunk.bytes)]);
}

/** `png` with its IHDR claiming `width` × `height`, its CRC fixed: the header bomb. */
export function pngClaiming(png: Uint8Array, width: number, height: number): Uint8Array {
  const [ihdr, ...rest] = pngChunks(png);
  const data = Buffer.from(ihdr!.bytes.subarray(8, 21));
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  return pngOf(png, [pngChunk('IHDR', data), ...rest.map((chunk) => chunk.bytes)]);
}

/** A JPEG segment: marker, length and data. */
export function jpegSegment(marker: number, data: Uint8Array | string): Uint8Array {
  const body = typeof data === 'string' ? Buffer.from(data, 'latin1') : Buffer.from(data);
  const out = Buffer.alloc(body.length + 4);
  out[0] = 0xff;
  out[1] = marker;
  out.writeUInt16BE(body.length + 2, 2);
  out.set(body, 4);
  return new Uint8Array(out);
}

/** A JPEG's markers up to its first scan, in order: 0xe0 for APP0, 0xfe for COM, and so on. */
export function jpegMarkers(jpeg: Uint8Array): number[] {
  const markers: number[] = [];
  for (let at = 2; at + 4 <= jpeg.length;) {
    const marker = jpeg[at + 1]!;
    markers.push(marker);
    if (marker === 0xda) break;
    at += 2 + Buffer.from(jpeg).readUInt16BE(at + 2);
  }
  return markers;
}

/** `jpeg` with `extra` segments right after its SOI. */
export const withJpegSegments = (jpeg: Uint8Array, extra: readonly Uint8Array[]): Uint8Array =>
  concat(jpeg.subarray(0, 2), ...extra, jpeg.subarray(2));

/** A WebP chunk: FourCC, little-endian size, data and its padding byte. */
export function webpChunk(fourcc: string, data: Uint8Array | string): Uint8Array {
  const body = typeof data === 'string' ? Buffer.from(data, 'latin1') : Buffer.from(data);
  const out = Buffer.alloc(8 + body.length + (body.length & 1));
  out.write(fourcc, 0, 'latin1');
  out.writeUInt32LE(body.length, 4);
  out.set(body, 8);
  return new Uint8Array(out);
}

/** A WebP's chunks after its RIFF header, with their FourCC and bytes (padding included). */
export function webpChunks(webp: Uint8Array): { fourcc: string; bytes: Uint8Array }[] {
  const chunks: { fourcc: string; bytes: Uint8Array }[] = [];
  for (let at = 12; at + 8 <= webp.length;) {
    const size = Buffer.from(webp).readUInt32LE(at + 4);
    const end = at + 8 + size + (size & 1);
    chunks.push({ fourcc: ascii(webp, at, 4), bytes: webp.subarray(at, end) });
    at = end;
  }
  return chunks;
}

/** A WebP of these chunks, its RIFF size set. */
export function webpOf(chunks: readonly Uint8Array[]): Uint8Array {
  const body = concat(Buffer.from('WEBP', 'latin1'), ...chunks);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return concat(head, body);
}
