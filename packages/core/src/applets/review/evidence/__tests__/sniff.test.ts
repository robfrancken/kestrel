import { EVIDENCE_MAX_SIDE } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { IMAGE_PARTS_MAX, sniff } from '../sniff';
import {
  anmf,
  concat,
  fctl,
  fixture,
  jpegSegment,
  pngChunk,
  pngChunks,
  pngClaiming,
  pngOf,
  webpChunk,
  webpChunks,
  webpOf,
  withJpegSegments,
} from './images';

// Review Phase 2 plan §3.4 items 3 and 4, and review focus 3: the type comes from the bytes alone, the whole
// container is walked with every length checked, and the pixel caps hold before anything could decode the image.

const refuses = (bytes: Uint8Array, reason: string) =>
  expect(() => sniff(bytes)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT', data: { reason } }));

describe('sniff', () => {
  it.each([
    ['screenshot.png', 'image/png'],
    ['phone.png', 'image/png'],
    ['screenshot.jpg', 'image/jpeg'],
    ['photo-gps.jpg', 'image/jpeg'],
    ['lossy.webp', 'image/webp'],
    ['lossless.webp', 'image/webp'],
    ['alpha.webp', 'image/webp'],
    ['meta.webp', 'image/webp'],
  ])('reads %s as %s, 12 × 8, from its bytes', (name, mime) => {
    const image = sniff(fixture(name));
    expect(image).toMatchObject({ mime, width: 12, height: 8 });
    // The parts cover the file, in order and without a gap.
    expect(image.parts[0]!.start).toBe(0);
    expect(image.parts.at(-1)!.end).toBe(fixture(name).length);
    for (const [i, part] of image.parts.entries())
      if (i > 0) expect(part.start).toBe(image.parts[i - 1]!.end);
  });

  it('names each part by its type', () => {
    expect(sniff(fixture('phone.png')).parts.map((part) => part.name)).toEqual([
      'signature',
      'IHDR',
      'eXIf',
      'iTXt',
      'tEXt',
      'tIME',
      'sRGB',
      'eXIf',
      'IDAT',
      'IEND',
    ]);
    expect(sniff(fixture('photo-gps.jpg')).parts.map((part) => part.name)).toEqual([
      'SOI',
      'APP0',
      'APP1',
      'APP1',
      'COM',
      'APP1',
      'APP13',
      'SOF0',
      'DHT',
      'DHT',
      'DHT',
      'DHT',
      'DQT',
      'DQT',
      'DRI',
      'SOS',
      'EOI',
    ]);
    expect(sniff(fixture('meta.webp')).parts.map((part) => part.name)).toEqual([
      'RIFF',
      'VP8X',
      'VP8 ',
      'EXIF',
      'XMP ',
    ]);
  });

  it("walks a progressive JPEG's scans past stuffed bytes, restart markers and fill bytes", () => {
    const jpeg = concat(
      new Uint8Array([0xff, 0xd8]),
      jpegSegment(0xc2, new Uint8Array([8, 0, 8, 0, 12, 1, 1, 0x11, 0])),
      jpegSegment(0xda, new Uint8Array([1, 1, 0, 0, 63, 0])),
      new Uint8Array([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xff]),
      jpegSegment(0xc4, new Uint8Array(17)),
      jpegSegment(0xda, new Uint8Array([1, 1, 0, 0, 63, 0])),
      new Uint8Array([0x78, 0xff, 0xd9]),
    );
    expect(sniff(jpeg)).toMatchObject({ mime: 'image/jpeg', width: 12, height: 8 });
    expect(sniff(jpeg).parts.map((part) => part.name)).toEqual(['SOI', 'SOF2', 'SOS', 'DHT', 'SOS', 'EOI']);
  });

  it.each([
    ['an SVG renamed .png', fixture('drawing-svg.png')],
    ['a GIF', fixture('animation.gif')],
    ['a HEIC photo', fixture('photo.heic')],
    ['a PDF', Buffer.from('%PDF-1.7\n%âãÏÓ\n1 0 obj\n')],
    ['HTML', Buffer.from('<!doctype html><img src=x onerror=alert(1)>')],
    ['a BMP', Buffer.from('BM\x00\x00\x00\x00\x00\x00\x00\x00', 'latin1')],
    ['a TIFF', Buffer.from('II*\x00\x08\x00\x00\x00', 'latin1')],
    ['an AVIF', Buffer.from('\x00\x00\x00\x1cftypavif\x00\x00\x00\x00', 'latin1')],
    ['a RIFF that is not WebP', Buffer.from('RIFF\x04\x00\x00\x00WAVE', 'latin1')],
    ['nothing at all', new Uint8Array()],
  ])('refuses %s', (_name, bytes) => refuses(new Uint8Array(bytes), 'unsupportedImage'));

  describe('cut-off and inconsistent files', () => {
    const png = fixture('screenshot.png');
    const jpeg = fixture('screenshot.jpg');
    const webp = fixture('lossy.webp');

    it('refuses a PNG, JPEG or WebP cut off anywhere', () => {
      for (const image of [png, jpeg, webp])
        for (const length of [8, 13, 30, Math.floor(image.length / 2), image.length - 1])
          refuses(image.subarray(0, length), 'unsupportedImage');
    });

    it('refuses a PNG whose chunk length runs past the end, or whose first chunk is not IHDR', () => {
      const chunks = pngChunks(png).map((chunk) => chunk.bytes);
      const long = Buffer.from(chunks[1]!);
      long.writeUInt32BE(1_000_000, 0);
      refuses(pngOf(png, [chunks[0]!, long, ...chunks.slice(2)]), 'unsupportedImage');
      refuses(pngOf(png, chunks.slice(1)), 'unsupportedImage');
      refuses(pngOf(png, [chunks[0]!, chunks[0]!, ...chunks.slice(1)]), 'unsupportedImage');
    });

    it('refuses a PNG without image data, and one with an unknown critical chunk', () => {
      const chunks = pngChunks(png);
      refuses(
        pngOf(
          png,
          chunks.filter((chunk) => chunk.type !== 'IDAT').map((chunk) => chunk.bytes),
        ),
        'unsupportedImage',
      );
      const [ihdr, ...rest] = chunks.map((chunk) => chunk.bytes);
      refuses(pngOf(png, [ihdr!, pngChunk('ZZZZ', 'x'), ...rest]), 'unsupportedImage');
      // An unknown ancillary chunk is fine: the strip drops it.
      expect(sniff(pngOf(png, [ihdr!, pngChunk('zzZz', 'x'), ...rest])).mime).toBe('image/png');
    });

    it('refuses a JPEG with no frame header before its scan, two frame headers, or no end', () => {
      const markers = sniff(jpeg).parts;
      const sof = markers.find((part) => part.name === 'SOF0')!;
      refuses(concat(jpeg.subarray(0, sof.start), jpeg.subarray(sof.end)), 'unsupportedImage');
      refuses(
        concat(jpeg.subarray(0, sof.end), jpeg.subarray(sof.start, sof.end), jpeg.subarray(sof.end)),
        'unsupportedImage',
      );
      refuses(jpeg.subarray(0, jpeg.length - 2), 'unsupportedImage');
      // A segment length shorter than its own length field.
      refuses(withJpegSegments(jpeg, [new Uint8Array([0xff, 0xfe, 0x00, 0x01])]), 'unsupportedImage');
    });

    it('refuses a WebP whose RIFF size is past the end, or whose chunk runs past it', () => {
      const big = Buffer.from(webp);
      big.writeUInt32LE(webp.length, 4);
      refuses(big, 'unsupportedImage');
      const [vp8] = webpChunks(webp).map((chunk) => chunk.bytes);
      const long = Buffer.from(vp8!);
      long.writeUInt32LE(vp8!.length * 2, 4);
      refuses(webpOf([long]), 'unsupportedImage');
    });

    it('refuses a WebP with no image, or a bad VP8 start code', () => {
      refuses(webpOf([webpChunk('EXIF', 'MM')]), 'unsupportedImage');
      const [vp8] = webpChunks(webp).map((chunk) => Buffer.from(chunk.bytes));
      vp8![11] = 0;
      refuses(webpOf([vp8!]), 'unsupportedImage');
    });

    it('keeps bytes after the end of the image as a part of their own, which the strip drops', () => {
      const tail = new Uint8Array([1, 2, 3]);
      for (const image of [png, jpeg, webp])
        expect(sniff(concat(image, tail)).parts.at(-1)).toEqual({
          name: 'trailing',
          start: image.length,
          end: image.length + 3,
          body: image.length,
        });
    });
  });

  describe('the pixel caps', () => {
    const png = fixture('screenshot.png');

    it('refuses a header claiming 30,000 × 30,000 pixels before anything decodes it', () => {
      refuses(pngClaiming(png, 30_000, 30_000), 'tooManyPixels');
    });

    it('allows 16,384 a side up to 40 megapixels, and nothing past either', () => {
      expect(sniff(pngClaiming(png, EVIDENCE_MAX_SIDE, 2_000))).toMatchObject({
        width: 16_384,
        height: 2_000,
      });
      expect(sniff(pngClaiming(png, 8_000, 5_000))).toMatchObject({ width: 8_000, height: 5_000 });
      refuses(pngClaiming(png, EVIDENCE_MAX_SIDE + 1, 1), 'tooManyPixels');
      refuses(pngClaiming(png, 1, EVIDENCE_MAX_SIDE + 1), 'tooManyPixels');
      refuses(pngClaiming(png, 8_000, 5_001), 'tooManyPixels');
      refuses(pngClaiming(png, 0, 8), 'unsupportedImage');
    });

    it("checks a JPEG's frame and a WebP's canvas the same way", () => {
      const jpeg = Buffer.from(fixture('screenshot.jpg'));
      const sof = sniff(jpeg).parts.find((part) => part.name === 'SOF0')!;
      jpeg.writeUInt16BE(9_000, sof.body + 1);
      jpeg.writeUInt16BE(9_000, sof.body + 3);
      refuses(jpeg, 'tooManyPixels');

      const webp = Buffer.from(fixture('alpha.webp'));
      // VP8X's canvas: width - 1 and height - 1, 24 bits each, after the flags and three reserved bytes.
      webp.writeUIntLE(16_383, 24, 3);
      webp.writeUIntLE(16_383, 27, 3);
      refuses(webp, 'tooManyPixels');
      const lossless = Buffer.from(fixture('lossless.webp'));
      // VP8L: width - 1 in the 14 bits after the signature byte.
      lossless.writeUInt16LE(lossless.readUInt16LE(21) | 0x3fff, 21);
      lossless[22] = lossless[22]! | 0xc0;
      lossless[23] = 0xff;
      lossless[24] = lossless[24]! | 0x0f;
      refuses(lossless, 'tooManyPixels');
    });
  });
});

// The #302 review's follow-ups: JPEG markers by allow-list, a cap on the parts walked, and animation frames inside the
// canvas.
describe('sniff, hardened', () => {
  const jpeg = fixture('screenshot.jpg');
  const png = fixture('screenshot.png');

  it.each([
    ['JPG (0xC8)', 0xc8],
    ['DHP, hierarchical (0xDE)', 0xde],
    ['EXP (0xDF)', 0xdf],
    ['JPG0, an extension (0xF0)', 0xf0],
    ['a reserved marker (0x02)', 0x02],
    ['a reserved marker (0xBF)', 0xbf],
  ])('refuses a JPEG with %s', (_name, marker) =>
    refuses(withJpegSegments(jpeg, [jpegSegment(marker, 'xx')]), 'unsupportedImage'),
  );

  it('takes the markers on the allow-list: DAC, DNL and every APPn', () => {
    const allowed = [0xcc, 0xdc, ...Array.from({ length: 16 }, (_, n) => 0xe0 + n), 0xfe];
    const image = sniff(
      withJpegSegments(
        jpeg,
        allowed.map((marker) => jpegSegment(marker, 'xx')),
      ),
    );
    expect(image.parts.slice(1, 4).map((part) => part.name)).toEqual(['DAC', 'DNL', 'APP0']);
  });

  it('refuses more parts than IMAGE_PARTS_MAX, quickly', () => {
    /** `count` copies of `part`, back to back. */
    const many = (count: number, part: Uint8Array) => Buffer.alloc(part.length * count, part);
    // Just under the cap is fine.
    expect(sniff(withJpegSegments(jpeg, [many(IMAGE_PARTS_MAX - 20, jpegSegment(0xfe, ''))]))).toMatchObject({
      mime: 'image/jpeg',
    });
    refuses(withJpegSegments(jpeg, [many(IMAGE_PARTS_MAX, jpegSegment(0xfe, ''))]), 'unsupportedImage');
    const [ihdr, ...rest] = pngChunks(png).map((chunk) => chunk.bytes);
    refuses(pngOf(png, [ihdr!, many(IMAGE_PARTS_MAX, pngChunk('zzZz', '')), ...rest]), 'unsupportedImage');
    const [vp8] = webpChunks(fixture('lossy.webp')).map((chunk) => chunk.bytes);
    refuses(webpOf([vp8!, many(IMAGE_PARTS_MAX, webpChunk('ZZZZ', ''))]), 'unsupportedImage');

    // 10 MiB of four-byte comments: the walk stops at the cap.
    const bomb = withJpegSegments(jpeg, [many((10 * 1024 * 1024) / 4, jpegSegment(0xfe, ''))]);
    const started = performance.now();
    refuses(bomb, 'unsupportedImage');
    expect(performance.now() - started).toBeLessThan(500);
  });

  describe('animation frames', () => {
    const [ihdr, ...rest] = pngChunks(png).map((chunk) => chunk.bytes);
    // screenshot.png is 12 × 8.
    const apng = (...frames: Uint8Array[]) =>
      pngOf(png, [
        ihdr!,
        pngChunk('acTL', new Uint8Array([0, 0, 0, frames.length, 0, 0, 0, 0])),
        ...frames,
        ...rest,
      ]);

    it('takes APNG frames inside the canvas, and refuses one past an edge or of a bad size', () => {
      expect(sniff(apng(fctl(0, 12, 8), fctl(1, 4, 4, 8, 4))).mime).toBe('image/png');
      refuses(apng(fctl(0, 13, 8)), 'unsupportedImage');
      refuses(apng(fctl(0, 4, 4, 9, 0)), 'unsupportedImage');
      refuses(apng(fctl(0, 4, 4, 0, 5)), 'unsupportedImage');
      refuses(apng(fctl(0, 0, 8)), 'unsupportedImage');
      // x + width overflowing 32 bits.
      refuses(apng(fctl(0, 4, 4, 0xffff_fffe, 0)), 'unsupportedImage');
      refuses(apng(pngChunk('fcTL', new Uint8Array(20))), 'unsupportedImage');
    });

    it('takes WebP ANMF frames inside the canvas, and refuses one past an edge', () => {
      const [vp8x, , vp8] = webpChunks(fixture('alpha.webp')).map((chunk) => Buffer.from(chunk.bytes));
      // An animation of the 12 × 8 canvas: VP8X with the animation flag, ANIM, then the frames.
      vp8x![8] = 0x02;
      const animation = (...frames: Uint8Array[]) =>
        webpOf([vp8x!, webpChunk('ANIM', new Uint8Array(6)), ...frames]);
      expect(sniff(animation(anmf(0, 0, 12, 8, vp8!), anmf(4, 2, 8, 6, vp8!))).mime).toBe('image/webp');
      refuses(animation(anmf(0, 0, 13, 8, vp8!)), 'unsupportedImage');
      refuses(animation(anmf(6, 0, 8, 8, vp8!)), 'unsupportedImage');
      refuses(animation(anmf(0, 2, 12, 8, vp8!)), 'unsupportedImage');
      refuses(animation(webpChunk('ANMF', new Uint8Array(10))), 'unsupportedImage');
    });
  });
});
