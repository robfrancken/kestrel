import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import { ICON_FILES, renderIcons } from '../build/render-icons.mjs';

const buildDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../build');
const scratch = mkdtempSync(path.join(tmpdir(), 'suite-icons-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Width and height from a PNG's IHDR chunk. */
function pngSize(bytes) {
  expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe('render-icons', () => {
  const first = path.join(scratch, 'first');
  const second = path.join(scratch, 'second');
  renderIcons(first);
  renderIcons(second);

  it('lists the app icon, every Linux size and both DMG backgrounds', () => {
    expect(ICON_FILES).toEqual(
      expect.arrayContaining([
        { file: 'icon.png', width: 1024, height: 1024 },
        ...[16, 32, 48, 64, 128, 256, 512].map((size) => ({
          file: `icons/${size}x${size}.png`,
          width: size,
          height: size,
        })),
        { file: 'background.png', width: 540, height: 380 },
        { file: 'background@2x.png', width: 1080, height: 760 },
      ]),
    );
  });

  it.each(ICON_FILES)('writes $file at $width×$height', ({ file, width, height }) => {
    expect(pngSize(readFileSync(path.join(first, file)))).toEqual({ width, height });
  });

  it.each(ICON_FILES)('renders $file identically every time', ({ file }) => {
    expect(readFileSync(path.join(second, file)).equals(readFileSync(path.join(first, file)))).toBe(true);
  });

  it.each(ICON_FILES)('has the committed build/$file up to date with icon.svg', ({ file }) => {
    expect(readFileSync(path.join(buildDir, file)).equals(readFileSync(path.join(first, file)))).toBe(true);
  });
});
