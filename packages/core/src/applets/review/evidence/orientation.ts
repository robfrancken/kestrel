import { startsWithText, type ImagePart, type SniffedImage } from './sniff';

// The #302 review's follow-up: a phone photo's EXIF says which way up it is, and stripping the EXIF would show it
// sideways. So the orientation (one number, 1–8) is the one thing read from the first EXIF APP1 of a JPEG, every
// offset bounds-checked, and strip.ts writes it back as a minimal EXIF of its own: nothing else of the original
// (camera, GPS, times) survives. Chromium turns JPEGs by their EXIF orientation, in `<img>` and when Copy image draws it.

const EXIF_ID = 'Exif\0\0';
const ORIENTATION_TAG = 0x0112;
/** TIFF's SHORT. */
const SHORT = 3;

/** IFD0's Orientation in a TIFF header and its IFDs; null when there is none or it can't be read. */
function readOrientation(tiff: Uint8Array): number | null {
  if (tiff.length < 8) return null;
  const little = startsWithText(tiff, 0, 'II');
  if (!little && !startsWithText(tiff, 0, 'MM')) return null;
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  if (view.getUint16(2, little) !== 42) return null;
  const ifd = view.getUint32(4, little);
  if (ifd + 2 > tiff.length) return null;
  const count = view.getUint16(ifd, little);
  for (let i = 0; i < count; i++) {
    const at = ifd + 2 + i * 12;
    if (at + 12 > tiff.length) return null;
    if (view.getUint16(at, little) !== ORIENTATION_TAG) continue;
    if (view.getUint16(at + 2, little) !== SHORT || view.getUint32(at + 4, little) !== 1) return null;
    const value = view.getUint16(at + 8, little);
    return value >= 1 && value <= 8 ? value : null;
  }
  return null;
}

/** The first EXIF APP1 of a JPEG and the orientation it gives, when that turns the image (2–8). */
export function exifTurn(
  bytes: Uint8Array,
  image: SniffedImage,
): { part: ImagePart; orientation: number } | null {
  if (image.mime !== 'image/jpeg') return null;
  const part = image.parts.find((p) => p.name === 'APP1' && startsWithText(bytes, p.body, EXIF_ID));
  if (!part) return null;
  const orientation = readOrientation(bytes.subarray(part.body + EXIF_ID.length, part.end));
  return orientation === null || orientation === 1 ? null : { part, orientation };
}

/** The JPEG's EXIF orientation: 1 (as stored) unless its EXIF turns it. */
export const jpegOrientation = (bytes: Uint8Array, image: SniffedImage): number =>
  exifTurn(bytes, image)?.orientation ?? 1;

/** Orientations 5–8 turn the image a quarter, so it shows `height` wide. */
export const turnsQuarter = (orientation: number): boolean => orientation >= 5;

/** An APP1 segment of a big-endian TIFF whose IFD0 holds only `orientation`. */
export function orientationSegment(orientation: number): Uint8Array {
  const out = new Uint8Array(36);
  const view = new DataView(out.buffer);
  view.setUint16(0, 0xffe1);
  // The length counts itself: "Exif\0\0", the TIFF header, the entry count, one entry and no next IFD.
  view.setUint16(2, 34);
  out.set(
    [...EXIF_ID].map((char) => char.charCodeAt(0)),
    4,
  );
  out.set([0x4d, 0x4d], 10);
  view.setUint16(12, 42);
  view.setUint32(14, 8);
  view.setUint16(18, 1);
  view.setUint16(20, ORIENTATION_TAG);
  view.setUint16(22, SHORT);
  view.setUint32(24, 1);
  view.setUint16(28, orientation);
  return out;
}
