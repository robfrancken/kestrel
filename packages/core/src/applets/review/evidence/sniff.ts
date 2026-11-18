import {
  EVIDENCE_MAX_PIXELS,
  EVIDENCE_MAX_SIDE,
  suiteError,
  type EvidenceMime,
  type EvidenceReason,
} from '@suite/contracts';

// Review Phase 2 plan §3.4 items 3 and 4 (REVIEW-11): what a screenshot is, from its bytes alone, never from a name
// or the browser's MIME type. A PNG, JPEG or WebP is walked from start to end with every length field checked against
// the file, so a cut-off or inconsistent file is refused rather than repaired, and its size is checked against the
// pixel caps before anything could decode it. Nothing here decodes pixels. Bytes after the end of the image (a second
// picture after a JPEG's EOI, data after a PNG's IEND) become a `trailing` part, which strip.ts drops. The #302
// review's follow-ups: JPEG markers come from an allow-list, a file has at most IMAGE_PARTS_MAX parts (10 MiB of
// four-byte segments would otherwise hold the core for most of a second), and animation frames lie inside the canvas.

/** One piece of the file, in order: a PNG chunk, a JPEG segment (SOS with its scan), a WebP chunk. */
export interface ImagePart {
  /** The chunk type (`IHDR`, `eXIf`), the segment (`APP1`, `SOF0`, `FFC8`) or the FourCC (`VP8X`, `XMP `). */
  name: string;
  start: number;
  end: number;
  /** Where the part's data begins, after its type and length. */
  body: number;
}

export interface SniffedImage {
  mime: EvidenceMime;
  width: number;
  height: number;
  /** The whole file, in parts without a gap. */
  parts: ImagePart[];
}

export const evidenceRefusal = (reason: EvidenceReason, message: string) =>
  suiteError('INVALID_INPUT', message, { data: { reason } });

const damaged = () =>
  evidenceRefusal('unsupportedImage', 'The image is damaged or cut off, so it was not kept');

const u16be = (b: Uint8Array, at: number): number => (b[at]! << 8) | b[at + 1]!;
const u16le = (b: Uint8Array, at: number): number => b[at]! | (b[at + 1]! << 8);
const u24le = (b: Uint8Array, at: number): number => b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);
const u32be = (b: Uint8Array, at: number): number => u16be(b, at) * 0x10000 + u16be(b, at + 2);
const u32le = (b: Uint8Array, at: number): number => u16le(b, at) + u16le(b, at + 2) * 0x10000;
const ascii = (b: Uint8Array, at: number, length: number): string =>
  String.fromCharCode(...b.subarray(at, at + length));
const startsWith = (b: Uint8Array, bytes: readonly number[], at = 0): boolean =>
  b.length >= at + bytes.length && bytes.every((byte, i) => b[at + i] === byte);
/** Whether `text` (Latin-1) is at `at`: an identifier such as `Exif\0\0` or `JFIF\0`. */
export const startsWithText = (b: Uint8Array, at: number, text: string): boolean =>
  [...text].every((char, i) => b[at + i] === char.charCodeAt(0));

/** At least 1 a side, at most EVIDENCE_MAX_SIDE a side and EVIDENCE_MAX_PIXELS in all. */
function checkSize(width: number, height: number): void {
  if (width < 1 || height < 1) throw damaged();
  if (width > EVIDENCE_MAX_SIDE || height > EVIDENCE_MAX_SIDE || width * height > EVIDENCE_MAX_PIXELS)
    throw evidenceRefusal('tooManyPixels', 'The image is too large to show, so it was not kept');
}

/** The most parts a file may have: far more than any real image's chunks, segments or frames. */
export const IMAGE_PARTS_MAX = 65_536;

/** Adds the part, refusing a file of more than IMAGE_PARTS_MAX. */
function add(parts: ImagePart[], part: ImagePart): void {
  if (parts.length >= IMAGE_PARTS_MAX) throw damaged();
  parts.push(part);
}

/** A frame of `width` × `height` at (`x`, `y`) lies inside the canvas. */
function checkFrame(
  canvas: { width: number; height: number },
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  if (width < 1 || height < 1 || x + width > canvas.width || y + height > canvas.height) throw damaged();
}

const trailing = (b: Uint8Array, from: number): ImagePart[] =>
  from < b.length ? [{ name: 'trailing', start: from, end: b.length, body: from }] : [];

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** A chunk type whose first letter is upper case is critical: a decoder must understand it. */
const PNG_CRITICAL = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND']);

/** PNG: IHDR first and once, each chunk within the file, at least one IDAT, IEND last; no unknown critical chunk. */
function walkPng(b: Uint8Array): SniffedImage {
  const parts: ImagePart[] = [{ name: 'signature', start: 0, end: 8, body: 8 }];
  let width = 0;
  let height = 0;
  let idat = false;
  for (let at = 8; ;) {
    if (at + 12 > b.length) throw damaged();
    const length = u32be(b, at);
    const name = ascii(b, at + 4, 4);
    const end = at + 12 + length;
    if (!/^[A-Za-z]{4}$/.test(name) || end > b.length) throw damaged();
    if (parts.length === 1) {
      if (name !== 'IHDR' || length !== 13) throw damaged();
      width = u32be(b, at + 8);
      height = u32be(b, at + 12);
      checkSize(width, height);
    } else if (name === 'IHDR') throw damaged();
    if ((name.charCodeAt(0) & 0x20) === 0 && !PNG_CRITICAL.has(name)) throw damaged();
    if (name === 'IDAT') idat = true;
    // APNG's frame control: sequence, width, height, x, y, then the delay and how it's drawn.
    if (name === 'fcTL') {
      if (length !== 26) throw damaged();
      const field = (n: number): number => u32be(b, at + 8 + 4 * n);
      checkFrame({ width, height }, field(3), field(4), field(1), field(2));
    }
    add(parts, { name, start: at, end, body: at + 8 });
    at = end;
    if (name === 'IEND') {
      if (length !== 0 || !idat) throw damaged();
      return { mime: 'image/png', width, height, parts: [...parts, ...trailing(b, at)] };
    }
  }
}

/** Start of frame: 0xC0–0xCF, except DHT (C4), JPG (C8) and DAC (CC). */
const isFrame = (marker: number): boolean =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
const isRestart = (marker: number): boolean => marker >= 0xd0 && marker <= 0xd7;

const JPEG_NAMES: Record<number, string> = {
  0xc4: 'DHT',
  0xcc: 'DAC',
  0xda: 'SOS',
  0xdb: 'DQT',
  0xdc: 'DNL',
  0xdd: 'DRI',
  0xfe: 'COM',
};
/** The segments a JPEG may have: frames, tables, scans, APPn and comments. JPG, hierarchical and reserved ones aren't. */
const isAllowed = (marker: number): boolean =>
  isFrame(marker) || marker in JPEG_NAMES || (marker >= 0xe0 && marker <= 0xef);
function jpegName(marker: number): string {
  if (marker >= 0xe0 && marker <= 0xef) return `APP${marker - 0xe0}`;
  if (isFrame(marker)) return `SOF${marker - 0xc0}`;
  return JPEG_NAMES[marker] ?? `FF${marker.toString(16).toUpperCase()}`;
}

/**
 * Where a scan's entropy-coded data ends: the next marker that isn't a stuffed byte, a restart or a fill byte. A plain
 * loop: `indexOf` per 0xFF took 0.5 s on 10 MiB of them, this about 50 ms whatever the bytes.
 */
function scanEnd(b: Uint8Array, from: number): number {
  for (let at = from; at + 1 < b.length; at++) {
    if (b[at] !== 0xff) continue;
    const next = b[at + 1]!;
    if (next !== 0x00 && next !== 0xff && !isRestart(next)) return at;
  }
  throw damaged();
}

/** JPEG: segments with their lengths within the file, one frame header before the first scan, each scan to EOI. */
function walkJpeg(b: Uint8Array): SniffedImage {
  const parts: ImagePart[] = [{ name: 'SOI', start: 0, end: 2, body: 2 }];
  let size: { width: number; height: number } | null = null;
  for (let at = 2; ;) {
    if (b[at] !== 0xff) throw damaged();
    // Fill bytes may come before a marker.
    let marker = at + 1;
    while (b[marker] === 0xff) marker++;
    if (marker >= b.length) throw damaged();
    const code = b[marker]!;
    if (code === 0xd9) {
      if (!parts.some((part) => part.name === 'SOS')) throw damaged();
      parts.push({ name: 'EOI', start: at, end: marker + 1, body: marker + 1 });
      return { mime: 'image/jpeg', ...size!, parts: [...parts, ...trailing(b, marker + 1)] };
    }
    if (!isAllowed(code) || marker + 3 > b.length) throw damaged();
    const length = u16be(b, marker + 1);
    const body = marker + 3;
    let end = marker + 1 + length;
    if (length < 2 || end > b.length) throw damaged();
    if (isFrame(code)) {
      // Precision, then height and width.
      if (size !== null || length < 8) throw damaged();
      size = { width: u16be(b, body + 3), height: u16be(b, body + 1) };
      checkSize(size.width, size.height);
    }
    if (code === 0xda) {
      if (size === null) throw damaged();
      end = scanEnd(b, end);
    }
    add(parts, { name: jpegName(code), start: at, end, body });
    at = end;
  }
}

/** The size a WebP bitstream chunk gives: VP8 (lossy, a key frame) or VP8L (lossless). */
function bitstreamSize(
  b: Uint8Array,
  name: string,
  body: number,
  length: number,
): { width: number; height: number } {
  if (name === 'VP8 ') {
    if (length < 10 || (b[body]! & 1) !== 0 || !startsWith(b, [0x9d, 0x01, 0x2a], body + 3)) throw damaged();
    return { width: u16le(b, body + 6) & 0x3fff, height: u16le(b, body + 8) & 0x3fff };
  }
  // VP8L: the signature byte, then 14 bits each of width - 1 and height - 1, the alpha bit and a version of 0.
  if (length < 5 || b[body] !== 0x2f || b[body + 4]! >> 5 !== 0) throw damaged();
  return {
    width: (u16le(b, body + 1) & 0x3fff) + 1,
    height: ((b[body + 2]! >> 6) | (b[body + 3]! << 2) | ((b[body + 4]! & 0x0f) << 10)) + 1,
  };
}

const WEBP_IMAGES = new Set(['VP8 ', 'VP8L', 'ANMF']);

/**
 * WebP: the RIFF size within the file, each chunk (with its padding byte) within the RIFF, and the first chunk a VP8,
 * VP8L or VP8X that gives the size. A VP8X file needs an image chunk too, and its bitstream's size is checked as well.
 */
function walkWebp(b: Uint8Array): SniffedImage {
  const riffEnd = 8 + u32le(b, 4);
  if (riffEnd < 12 || riffEnd > b.length) throw damaged();
  const parts: ImagePart[] = [{ name: 'RIFF', start: 0, end: 12, body: 12 }];
  let size: { width: number; height: number } | null = null;
  for (let at = 12; at < riffEnd;) {
    if (at + 8 > riffEnd) throw damaged();
    const name = ascii(b, at, 4);
    const length = u32le(b, at + 4);
    const body = at + 8;
    const end = body + length + (length & 1);
    if (end > riffEnd) throw damaged();
    if (parts.length === 1) {
      if (name === 'VP8X') {
        if (length < 10) throw damaged();
        size = { width: u24le(b, body + 4) + 1, height: u24le(b, body + 7) + 1 };
      } else if (name === 'VP8 ' || name === 'VP8L') size = bitstreamSize(b, name, body, length);
      else throw damaged();
      checkSize(size.width, size.height);
    } else if (name === 'VP8X') throw damaged();
    else if (name === 'VP8 ' || name === 'VP8L') {
      const inner = bitstreamSize(b, name, body, length);
      checkSize(inner.width, inner.height);
    } else if (name === 'ANMF') {
      // The frame's x / 2, y / 2, width - 1 and height - 1, 24 bits each, before its duration and flags.
      if (length < 16) throw damaged();
      const field = (n: number): number => u24le(b, body + 3 * n);
      checkFrame(size!, field(0) * 2, field(1) * 2, field(2) + 1, field(3) + 1);
    }
    add(parts, { name, start: at, end, body });
    at = end;
  }
  if (size === null || !parts.some((part) => WEBP_IMAGES.has(part.name))) throw damaged();
  return { mime: 'image/webp', ...size, parts: [...parts, ...trailing(b, riffEnd)] };
}

/** The image's type, size and parts; INVALID_INPUT `unsupportedImage` or `tooManyPixels` otherwise. */
export function sniff(bytes: Uint8Array): SniffedImage {
  if (startsWith(bytes, PNG_SIGNATURE)) return walkPng(bytes);
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return walkJpeg(bytes);
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP')
    return walkWebp(bytes);
  throw evidenceRefusal('unsupportedImage', 'Only PNG, JPEG and WebP images can be kept');
}
