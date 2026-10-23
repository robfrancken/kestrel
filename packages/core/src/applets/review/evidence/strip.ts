import type { ImagePart, SniffedImage } from './sniff';

// Review Phase 2 plan §3.4 item 5 (REVIEW-11): a screenshot's metadata goes before it is stored, by dropping whole
// chunks and segments of the file sniff.ts walked. Nothing is decoded or re-encoded, so the image data that stays is
// byte for byte the tester's. What is kept is a list: anything not on it goes, EXIF (with GPS), XMP, text chunks,
// comments, maker data and whatever follows the end of the image included.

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

/** APP0 only as JFIF, APP2 only as an ICC profile, APP14 only as Adobe's colour transform; COM and other APPn go. */
const JPEG_APP_KEPT: Record<string, string> = { APP0: 'JFIF\0', APP2: 'ICC_PROFILE\0', APP14: 'Adobe' };

/** Everything but EXIF, `XMP ` and unknown chunks. */
const WEBP_KEPT = new Set(['RIFF', 'VP8X', 'ICCP', 'ANIM', 'ANMF', 'ALPH', 'VP8 ', 'VP8L']);
/** VP8X's flags for the EXIF and XMP chunks. */
const WEBP_METADATA_FLAGS = 0x08 | 0x04;

const startsWithText = (bytes: Uint8Array, at: number, text: string): boolean =>
  [...text].every((char, i) => bytes[at + i] === char.charCodeAt(0));

function kept(bytes: Uint8Array, image: SniffedImage, part: ImagePart): boolean {
  switch (image.mime) {
    case 'image/png':
      return PNG_KEPT.has(part.name);
    case 'image/jpeg': {
      if (part.name === 'COM' || part.name === 'trailing') return false;
      if (!/^APP\d+$/.test(part.name)) return true;
      const id = JPEG_APP_KEPT[part.name];
      return id !== undefined && startsWithText(bytes, part.body, id);
    }
    case 'image/webp':
      return WEBP_KEPT.has(part.name);
  }
}

/** The file without its metadata. A WebP's RIFF size and VP8X flags follow what was dropped. */
export function strip(bytes: Uint8Array, image: SniffedImage): Uint8Array {
  const parts = image.parts.filter((part) => kept(bytes, image, part));
  const out = new Uint8Array(parts.reduce((total, part) => total + part.end - part.start, 0));
  let at = 0;
  for (const part of parts) {
    out.set(bytes.subarray(part.start, part.end), at);
    if (part.name === 'VP8X') out[at + 8] = out[at + 8]! & ~WEBP_METADATA_FLAGS;
    at += part.end - part.start;
  }
  if (image.mime === 'image/webp') new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}
