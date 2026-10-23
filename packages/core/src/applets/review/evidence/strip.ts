import { exifTurn, orientationSegment } from './orientation';
import { startsWithText, type ImagePart, type SniffedImage } from './sniff';

// Review Phase 2 plan §3.4 item 5 (REVIEW-11): a screenshot's metadata goes before it is stored, by dropping whole
// chunks and segments of the file sniff.ts walked. Nothing is decoded or re-encoded, so the image data that stays is
// byte for byte the tester's. What is kept is a list: anything not on it goes, EXIF (with GPS), XMP, text chunks,
// comments, maker data and whatever follows the end of the image included. The #302 review's follow-ups: a JPEG's
// APP0 is cut to its 16-byte JFIF header (no thumbnail), and its EXIF orientation is written back as a minimal EXIF
// (orientation.ts), so a phone photo still shows the right way up.

/** Image data, colour and transparency, and APNG's frames. tEXt, zTXt, iTXt, eXIf, tIME and the rest go. */
const PNG_KEPT = new Set([
  'signature',
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'cHRM',
  'gAMA',
  'iCCP',
  'sBIT',
  'sRGB',
  'bKGD',
  'pHYs',
  'acTL',
  'fcTL',
  'fdAT',
]);

/** The image itself: start and end, frames (SOFn), tables, scans and the line count. */
const JPEG_KEPT = new Set(['SOI', 'EOI', 'SOS', 'DHT', 'DAC', 'DQT', 'DRI', 'DNL']);
/** APPn kept as they are, by their identifier: an ICC profile, Adobe's colour transform. */
const JPEG_APP_KEPT: Record<string, string> = { APP2: 'ICC_PROFILE\0', APP14: 'Adobe' };
const JFIF_ID = 'JFIF\0';
/** APP0's JFIF header after the length: identifier, version, units, densities and the thumbnail's size. */
const JFIF_HEADER = 14;

/** Everything but EXIF, `XMP ` and unknown chunks. */
const WEBP_KEPT = new Set(['RIFF', 'VP8X', 'ICCP', 'ANIM', 'ANMF', 'ALPH', 'VP8 ', 'VP8L']);
/** VP8X's flags for the EXIF and XMP chunks. */
const WEBP_METADATA_FLAGS = 0x08 | 0x04;

/** APP0 as its JFIF header alone, saying there is no thumbnail; null for any other APP0. */
function jfifHeader(bytes: Uint8Array, part: ImagePart): Uint8Array | null {
  if (!startsWithText(bytes, part.body, JFIF_ID) || part.end - part.body < JFIF_HEADER) return null;
  const out = new Uint8Array(4 + JFIF_HEADER);
  out.set([0xff, 0xe0, 0x00, 2 + JFIF_HEADER]);
  out.set(bytes.subarray(part.body, part.body + JFIF_HEADER), 4);
  out[out.length - 2] = 0;
  out[out.length - 1] = 0;
  return out;
}

/** What the stripped file keeps of a JPEG part: the bytes, a rewritten segment, or null. */
function jpegPiece(bytes: Uint8Array, part: ImagePart, turn: ReturnType<typeof exifTurn>): Uint8Array | null {
  if (JPEG_KEPT.has(part.name) || /^SOF\d+$/.test(part.name)) return bytes.subarray(part.start, part.end);
  if (part.name === 'APP0') return jfifHeader(bytes, part);
  if (part.name === 'APP1') return turn?.part === part ? orientationSegment(turn.orientation) : null;
  const id = JPEG_APP_KEPT[part.name];
  return id !== undefined && startsWithText(bytes, part.body, id)
    ? bytes.subarray(part.start, part.end)
    : null;
}

function piece(
  bytes: Uint8Array,
  image: SniffedImage,
  part: ImagePart,
  turn: ReturnType<typeof exifTurn>,
): Uint8Array | null {
  switch (image.mime) {
    case 'image/png':
      return PNG_KEPT.has(part.name) ? bytes.subarray(part.start, part.end) : null;
    case 'image/jpeg':
      return jpegPiece(bytes, part, turn);
    case 'image/webp': {
      if (!WEBP_KEPT.has(part.name)) return null;
      if (part.name !== 'VP8X') return bytes.subarray(part.start, part.end);
      const vp8x = bytes.slice(part.start, part.end);
      vp8x[8] = vp8x[8]! & ~WEBP_METADATA_FLAGS;
      return vp8x;
    }
  }
}

/** The file without its metadata. A WebP's RIFF size and VP8X flags follow what was dropped. */
export function strip(bytes: Uint8Array, image: SniffedImage): Uint8Array {
  const turn = exifTurn(bytes, image);
  const pieces = image.parts.map((part) => piece(bytes, image, part, turn)).filter((kept) => kept !== null);
  const out = new Uint8Array(pieces.reduce((total, kept) => total + kept.length, 0));
  let at = 0;
  for (const kept of pieces) {
    out.set(kept, at);
    at += kept.length;
  }
  if (image.mime === 'image/webp') new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}
