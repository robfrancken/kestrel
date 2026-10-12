// Renders every icon and installer image from icon.svg (WP 3.4 item 6). electron-builder derives the macOS .icns
// and Windows .ico from icon.png, and the Linux packages take icons/. Run `pnpm --filter @suite/desktop icons`
// after changing icon.svg and commit the output; test/icons.test.mjs fails while it is stale.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Resvg } from '@resvg/resvg-js';

const here = path.dirname(fileURLToPath(import.meta.url));
const LINUX_SIZES = [16, 32, 48, 64, 128, 256, 512];

/** Every file the renderer writes, relative to its output directory. */
export const ICON_FILES = [
  { file: 'icon.png', width: 1024, height: 1024 },
  ...LINUX_SIZES.map((size) => ({ file: `icons/${size}x${size}.png`, width: size, height: size })),
  { file: 'background.png', width: 540, height: 380 },
  { file: 'background@2x.png', width: 1080, height: 760 },
];

/**
 * The DMG window background at electron-builder's default 540×380 window, icons at (130, 220) and (410, 220): a
 * soft wash with an arrow from the app to the Applications folder. No words, so nothing to translate.
 */
const BACKGROUND_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="540" height="380" viewBox="0 0 540 380">
  <defs>
    <linearGradient id="wash" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#f8fafc"/>
      <stop offset="1" stop-color="#e2e8f0"/>
    </linearGradient>
  </defs>
  <rect width="540" height="380" fill="url(#wash)"/>
  <g fill="none" stroke="#94a3b8" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">
    <path d="M222 220h96"/>
    <path d="M298 198l22 22-22 22"/>
  </g>
</svg>`;

/** Renders an SVG to a PNG of the given width; no system fonts, so the bytes are the same on every machine. */
function render(svg, width) {
  return new Resvg(svg, { fitTo: { mode: 'width', value: width }, font: { loadSystemFonts: false } })
    .render()
    .asPng();
}

/** Writes every file in ICON_FILES under outDir. */
export function renderIcons(outDir = here) {
  const icon = readFileSync(path.join(here, 'icon.svg'), 'utf8');
  mkdirSync(path.join(outDir, 'icons'), { recursive: true });
  for (const { file, width } of ICON_FILES) {
    const svg = file.startsWith('background') ? BACKGROUND_SVG : icon;
    writeFileSync(path.join(outDir, file), render(svg, width));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) renderIcons();
