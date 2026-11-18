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

/** A JFIF APP0 segment, with a `side` × `side` RGB thumbnail when given. */
export function jfifApp0(side = 0): Uint8Array {
  const head = Buffer.from([0x4a, 0x46, 0x49, 0x46, 0x00, 1, 2, 1, 0, 72, 0, 72, side, side]);
  return jpegSegment(0xe0, concat(head, new Uint8Array(side * side * 3).fill(0xab)));
}

/**
 * An EXIF APP1 segment: IFD0 with Make and, when given, Orientation, and a GPS IFD with a latitude. `order` is the TIFF
 * byte order; `ifdAt` moves IFD0 (past the end, for a broken one).
 */
export function exifApp1(
  options: { orientation?: number; order?: 'II' | 'MM'; ifdAt?: number } = {},
): Uint8Array {
  const little = (options.order ?? 'II') === 'II';
  const tiff = Buffer.alloc(200);
  const u16 = (value: number, at: number) =>
    little ? tiff.writeUInt16LE(value, at) : tiff.writeUInt16BE(value, at);
  const u32 = (value: number, at: number) =>
    little ? tiff.writeUInt32LE(value, at) : tiff.writeUInt32BE(value, at);
  tiff.write(little ? 'II' : 'MM', 0, 'latin1');
  u16(42, 2);
  u32(options.ifdAt ?? 8, 4);
  const entries: [tag: number, type: number, count: number, value: number][] = [[0x010f, 2, 8, 100]];
  if (options.orientation !== undefined) entries.push([0x0112, 3, 1, options.orientation]);
  entries.push([0x8825, 4, 1, 140]);
  u16(entries.length, 8);
  entries.forEach(([tag, type, count, value], i) => {
    const at = 10 + i * 12;
    u16(tag, at);
    u16(type, at + 2);
    u32(count, at + 4);
    // A SHORT sits in the first two bytes of the value field.
    if (type === 3) u16(value, at + 8);
    else u32(value, at + 8);
  });
  tiff.write('PhoneCo\0', 100, 'latin1');
  // The GPS IFD: GPSLatitudeRef "N".
  u16(1, 140);
  u16(0x0001, 142);
  u16(2, 144);
  u32(2, 146);
  tiff.write('N\0', 150, 'latin1');
  return jpegSegment(0xe1, concat(Buffer.from('Exif\0\0', 'latin1'), tiff));
}

/** A WebP ANMF chunk: the frame at (`x`, `y`), `width` × `height`, around `frame` (its image chunks). */
export function anmf(x: number, y: number, width: number, height: number, frame: Uint8Array): Uint8Array {
  const head = Buffer.alloc(16);
  head.writeUIntLE(x / 2, 0, 3);
  head.writeUIntLE(y / 2, 3, 3);
  head.writeUIntLE(width - 1, 6, 3);
  head.writeUIntLE(height - 1, 9, 3);
  head.writeUIntLE(100, 12, 3);
  return webpChunk('ANMF', concat(head, frame));
}

/** An APNG fcTL chunk: frame `sequence`, `width` × `height` at (`x`, `y`). */
export function fctl(sequence: number, width: number, height: number, x = 0, y = 0): Uint8Array {
  const data = Buffer.alloc(26);
  data.writeUInt32BE(sequence, 0);
  data.writeUInt32BE(width, 4);
  data.writeUInt32BE(height, 8);
  data.writeUInt32BE(x, 12);
  data.writeUInt32BE(y, 16);
  data.writeUInt16BE(1, 20);
  data.writeUInt16BE(10, 22);
  return pngChunk('fcTL', data);
}
