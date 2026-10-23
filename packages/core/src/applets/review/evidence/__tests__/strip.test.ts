import { describe, expect, it } from 'vitest';

import { jpegOrientation } from '../orientation';
import { sniff } from '../sniff';
import { strip } from '../strip';
import {
  concat,
  exifApp1,
  fctl,
  fixture,
  jfifApp0,
  jpegMarkers,
  jpegSegment,
  pngChunk,
  pngChunks,
  webpChunk,
  webpChunks,
  webpOf,
  withJpegSegments,
  withPngChunks,
} from './images';

// Review Phase 2 plan §3.4 item 5 and review focus 3: metadata goes by dropping whole chunks and segments, with no
// decode and no re-encode, so the image data that stays is byte for byte what the tester's file had.

const stripped = (bytes: Uint8Array): Uint8Array => strip(bytes, sniff(bytes));
const has = (bytes: Uint8Array, text: string): boolean =>
  Buffer.from(bytes).includes(Buffer.from(text, 'latin1'));

describe('strip', () => {
  describe('PNG', () => {
    it('drops eXIf, iTXt, tEXt and tIME, and keeps the image chunks unchanged', () => {
      const phone = fixture('phone.png');
      const out = stripped(phone);
      expect(pngChunks(out).map((chunk) => chunk.type)).toEqual(['IHDR', 'sRGB', 'IDAT', 'IEND']);
      const kept = new Map(pngChunks(phone).map((chunk) => [chunk.type, chunk.bytes]));
      for (const chunk of pngChunks(out)) expect(chunk.bytes).toEqual(kept.get(chunk.type));
      expect(has(out, 'PhoneCo')).toBe(false);
      expect(has(out, 'GPSLatitude')).toBe(false);
      expect(has(out, 'Taken at home')).toBe(false);
      // The result is a PNG the walker reads the same way.
      expect(sniff(out)).toMatchObject({ mime: 'image/png', width: 12, height: 8 });
    });

    it('keeps colour and transparency chunks, and drops zTXt and unknown ancillary chunks', () => {
      const png = withPngChunks(fixture('screenshot.png'), [
        pngChunk('gAMA', new Uint8Array([0, 0, 0xb1, 0x8f])),
        pngChunk('pHYs', new Uint8Array(9)),
        pngChunk('zTXt', 'Comment\x00\x00x'),
        pngChunk('prVt', 'secret'),
      ]);
      expect(pngChunks(stripped(png)).map((chunk) => chunk.type)).toEqual([
        'IHDR',
        'gAMA',
        'pHYs',
        'sRGB',
        'IDAT',
        'IEND',
      ]);
    });

    it("keeps an APNG's frames", () => {
      const png = fixture('screenshot.png');
      const [ihdr, ...rest] = pngChunks(png);
      const apng = concat(
        png.subarray(0, 8),
        ihdr!.bytes,
        pngChunk('acTL', new Uint8Array([0, 0, 0, 2, 0, 0, 0, 0])),
        fctl(0, 12, 8),
        pngChunk('tEXt', 'Software\x00Recorder'),
        ...rest.filter((chunk) => chunk.type !== 'IEND').map((chunk) => chunk.bytes),
        fctl(1, 12, 8),
        pngChunk('fdAT', new Uint8Array([0, 0, 0, 3, 1, 2, 3])),
        rest.at(-1)!.bytes,
      );
      expect(pngChunks(stripped(apng)).map((chunk) => chunk.type)).toEqual([
        'IHDR',
        'acTL',
        'fcTL',
        'sRGB',
        'IDAT',
        'fcTL',
        'fdAT',
        'IEND',
      ]);
    });

    it('drops bytes after IEND', () => {
      const png = fixture('screenshot.png');
      const out = stripped(concat(png, Buffer.from('PK\x03\x04zip', 'latin1')));
      expect(has(out, 'PK')).toBe(false);
      expect(out.length).toBeLessThan(png.length);
    });
  });

  describe('JPEG', () => {
    it('drops the EXIF with GPS, the XMP, Photoshop data and the comment, and keeps JFIF and the image', () => {
      const photo = fixture('photo-gps.jpg');
      const out = stripped(photo);
      expect(jpegMarkers(out)).toEqual([0xe0, 0xc0, 0xc4, 0xc4, 0xc4, 0xc4, 0xdb, 0xdb, 0xdd, 0xda]);
      expect(has(out, 'Exif')).toBe(false);
      expect(has(out, 'PhoneCo')).toBe(false);
      expect(has(out, 'GPSLatitude')).toBe(false);
      expect(has(out, 'Taken at')).toBe(false);
      expect(has(out, 'Photoshop')).toBe(false);
      // From the frame header to the end, the bytes are the file's own.
      const from = (bytes: Uint8Array) =>
        bytes.subarray(sniff(bytes).parts.find((p) => p.name === 'SOF0')!.start);
      expect(from(out)).toEqual(from(photo));
      expect(sniff(out)).toMatchObject({ mime: 'image/jpeg', width: 12, height: 8 });
    });

    it('keeps an ICC profile and Adobe colour data, and drops the other APPn segments', () => {
      const jpeg = withJpegSegments(fixture('screenshot.jpg'), [
        jpegSegment(0xe2, 'ICC_PROFILE\x00\x01\x01profile'),
        jpegSegment(0xe2, 'MPF\x00II*\x00'),
        jpegSegment(0xee, 'Adobe\x00\x64\x00\x00\x00\x00\x01'),
        jpegSegment(0xe0, 'JFXX\x00\x10thumbnail'),
        jpegSegment(0xe5, 'Vendor'),
        jpegSegment(0xfe, 'Comment'),
      ]);
      const out = stripped(jpeg);
      expect(jpegMarkers(out).slice(0, 3)).toEqual([0xe2, 0xee, 0xe0]);
      expect(has(out, 'ICC_PROFILE')).toBe(true);
      expect(has(out, 'Adobe')).toBe(true);
      for (const gone of ['MPF', 'JFXX', 'Vendor', 'Comment', 'Exif']) expect(has(out, gone)).toBe(false);
    });

    it('drops what follows the end of the image, such as a second picture', () => {
      const jpeg = fixture('screenshot.jpg');
      const out = stripped(concat(jpeg, fixture('photo-gps.jpg')));
      expect(has(out, 'GPS')).toBe(false);
      expect(out.subarray(-2)).toEqual(new Uint8Array([0xff, 0xd9]));
    });
  });

  describe('WebP', () => {
    it('drops EXIF and XMP, clears their flags in VP8X, and fixes the RIFF size', () => {
      const meta = fixture('meta.webp');
      expect(meta[20]! & 0x0c).toBe(0x0c);
      const out = stripped(meta);
      expect(webpChunks(out).map((chunk) => chunk.fourcc)).toEqual(['VP8X', 'VP8 ']);
      expect(out[20]! & 0x0c).toBe(0);
      expect(Buffer.from(out).readUInt32LE(4)).toBe(out.length - 8);
      expect(has(out, 'PhoneCo')).toBe(false);
      expect(has(out, 'GPSLatitude')).toBe(false);
      const image = (bytes: Uint8Array) => webpChunks(bytes).find((chunk) => chunk.fourcc === 'VP8 ')!.bytes;
      expect(image(out)).toEqual(image(meta));
      expect(sniff(out)).toMatchObject({ mime: 'image/webp', width: 12, height: 8 });
    });

    it('keeps alpha, ICC and animation chunks, keeps the other flags, and drops unknown chunks', () => {
      const [vp8x, alph, vp8] = webpChunks(fixture('alpha.webp')).map((chunk) => Buffer.from(chunk.bytes));
      vp8x![8] = vp8x![8]! | 0x20 | 0x08;
      const webp = webpOf([
        vp8x!,
        webpChunk('ICCP', 'profile'),
        webpChunk('EXIF', 'MM\x00*'),
        alph!,
        vp8!,
        webpChunk('ZZZZ', 'x'),
      ]);
      const out = stripped(webp);
      expect(webpChunks(out).map((chunk) => chunk.fourcc)).toEqual(['VP8X', 'ICCP', 'ALPH', 'VP8 ']);
      // ICC and alpha stay set; EXIF is cleared.
      expect(out[20]).toBe(0x30);
    });

    it('leaves a simple WebP as it was', () => {
      for (const name of ['lossy.webp', 'lossless.webp'])
        expect(stripped(fixture(name))).toEqual(fixture(name));
    });
  });
});

// The #302 review's follow-ups: JPEG segments by allow-list, APP0 cut to its header, and the EXIF orientation kept as
// the one value that survives, so a phone photo still shows the right way up.
describe('strip, hardened', () => {
  const jpeg = fixture('screenshot.jpg');
  // screenshot.jpg without its own APP0 (bytes 2–19) and EXIF APP1.
  const bare = (() => {
    const image = sniff(jpeg);
    return concat(
      ...image.parts
        .filter((part) => part.name !== 'APP0' && part.name !== 'APP1')
        .map((part) => jpeg.subarray(part.start, part.end)),
    );
  })();
  const app1s = (bytes: Uint8Array) => sniff(bytes).parts.filter((part) => part.name === 'APP1');

  it('cuts APP0 to its 16-byte header, so a JFIF thumbnail goes', () => {
    const out = stripped(withJpegSegments(bare, [jfifApp0(4)]));
    const app0 = sniff(out).parts.find((part) => part.name === 'APP0')!;
    expect([...out.subarray(app0.start, app0.end)]).toEqual([
      0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 2, 1, 0, 72, 0, 72, 0, 0,
    ]);
    expect(has(out, '\xab\xab\xab')).toBe(false);
    // An APP0 too short for its header goes whole.
    expect(jpegMarkers(stripped(withJpegSegments(bare, [jpegSegment(0xe0, 'JFIF\0')])))).not.toContain(0xe0);
  });

  it.each(['II', 'MM'] as const)(
    'keeps the orientation (%s) as a minimal EXIF, and nothing else from it',
    (order) => {
      const photo = withJpegSegments(bare, [jfifApp0(), exifApp1({ orientation: 6, order })]);
      expect(jpegOrientation(photo, sniff(photo))).toBe(6);
      const out = stripped(photo);
      const [app1, ...others] = app1s(out);
      expect(others).toEqual([]);
      // Marker, length, "Exif\0\0", the TIFF header, one IFD entry and no next IFD.
      expect(app1!.end - app1!.start).toBe(36);
      expect(jpegOrientation(out, sniff(out))).toBe(6);
      expect(has(out, 'PhoneCo')).toBe(false);
      expect(jpegMarkers(out).slice(0, 2)).toEqual([0xe0, 0xe1]);
    },
  );

  it('keeps no EXIF for the upright orientation, none, a value out of range, or a broken IFD', () => {
    for (const exif of [
      exifApp1({ orientation: 1 }),
      exifApp1(),
      exifApp1({ orientation: 9 }),
      exifApp1({ orientation: 6, ifdAt: 4000 }),
      exifApp1({ orientation: 6, ifdAt: 196 }),
      jpegSegment(0xe1, 'Exif\0\0MM\0*'),
    ]) {
      const photo = withJpegSegments(bare, [exif]);
      expect(app1s(stripped(photo))).toEqual([]);
    }
  });

  it('reads the first EXIF only', () => {
    const photo = withJpegSegments(bare, [exifApp1({ orientation: 3 }), exifApp1({ orientation: 6 })]);
    expect(jpegOrientation(photo, sniff(photo))).toBe(3);
    expect(app1s(stripped(photo))).toHaveLength(1);
  });
});
