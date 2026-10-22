import type { ExplainPlan } from '@suite/contracts';

import { clipLabel, FLAME_ROW, flameHeight, flameRects, stepLabel } from './flame';
import { highlightsByNode, measureOf, type WidthBy } from './model';

// The flame graph as an image file (WP 5.9 plan Task F2b): a standalone SVG with the theme's colours written in, and a
// PNG drawn from it. Every label is the database server's text: it is XML-escaped, and the SVG holds no script,
// foreignObject, link or external reference, so nothing in it runs or loads when it's opened (review of #182).

/** The theme's colours the image is drawn in, as CSS colour values. */
export interface FlameColors {
  background: string;
  text: string;
  fill: string;
  highlight: string;
  line: string;
}

/** The CSS variables behind the tokens (`text` is `--foreground`, `line` is `--border`: ui-kit's styles.css). */
const TOKENS: Record<keyof FlameColors, string> = {
  background: '--background',
  text: '--foreground',
  fill: '--accent-soft',
  highlight: '--warning-soft',
  line: '--border',
};

/** For a token the document doesn't define: no fill, and text in the viewer's default colour. */
const MISSING: FlameColors = {
  background: 'none',
  text: 'currentColor',
  fill: 'none',
  highlight: 'none',
  line: 'none',
};

/** The colours of the theme on show, read from the tokens on `root`. */
export function flameColors(root: Element = document.documentElement): FlameColors {
  const style = getComputedStyle(root);
  const read = (key: keyof FlameColors): string => style.getPropertyValue(TOKENS[key]).trim() || MISSING[key];
  return {
    background: read('background'),
    text: read('text'),
    fill: read('fill'),
    highlight: read('highlight'),
    line: read('line'),
  };
}

/** Whether XML 1.0 can hold this code point: not a C0 control other than tab, LF or CR, a lone surrogate, U+FFFE or
 *  U+FFFF. */
const xmlChar = (code: number): boolean =>
  code === 0x9 ||
  code === 0xa ||
  code === 0xd ||
  (code >= 0x20 && code <= 0xd7ff) ||
  (code >= 0xe000 && code <= 0xfffd) ||
  code >= 0x10000;

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

/** Text made safe for XML content and attribute values. */
export function escapeXml(text: string): string {
  let safe = '';
  // By code point: a lone surrogate comes on its own and is dropped.
  for (const char of text) if (xmlChar(char.codePointAt(0) ?? 0)) safe += ENTITIES[char] ?? char;
  return safe;
}

const FONT = 'Geist, ui-sans-serif, system-ui, sans-serif';
const PADDING = 8;
const DEFAULT_WIDTH = 1200;

/** The flame graph as a standalone SVG document, `width` px wide plus padding. */
export function flameSvg(plan: ExplainPlan, by: WidthBy, colors: FlameColors, width = DEFAULT_WIDTH): string {
  const rects = flameRects(plan.root, measureOf(plan, by), width);
  const highlighted = highlightsByNode(plan);
  const outerWidth = width + 2 * PADDING;
  const outerHeight = flameHeight(rects) + 2 * PADDING;
  const color = (value: string): string => escapeXml(value);
  const parts = rects.map((rect) => {
    const label = rect.node ? stepLabel(rect.node) : `+${rect.merged}`;
    const fill = !rect.node ? colors.line : highlighted.has(rect.id) ? colors.highlight : colors.fill;
    const text = clipLabel(label, rect.w);
    return [
      `<g transform="translate(${rect.x + PADDING} ${rect.y + PADDING})">`,
      `<title>${escapeXml(label)}</title>`,
      `<rect width="${Math.max(rect.w - 1, 0.5)}" height="${FLAME_ROW - 2}" rx="2" fill="${color(fill)}" stroke="${color(colors.line)}"/>`,
      text ? `<text x="4" y="14" fill="${color(colors.text)}">${escapeXml(text)}</text>` : '',
      '</g>',
    ].join('');
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${outerWidth}" height="${outerHeight}" viewBox="0 0 ${outerWidth} ${outerHeight}">`,
    `<rect width="100%" height="100%" fill="${color(colors.background)}"/>`,
    `<g font-family="${FONT}" font-size="11">`,
    ...parts,
    '</g></svg>',
  ].join('');
}

/** The widest PNG drawn, in px; a wider image is scaled down to it. */
export const PNG_MAX_WIDTH = 8192;

/** The SVG drawn into a PNG at `scale` (at most PNG_MAX_WIDTH wide), as base64. */
export async function svgToPng(svg: string, scale = 2, maxWidth = PNG_MAX_WIDTH): Promise<string> {
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const factor = Math.min(scale, maxWidth / image.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * factor);
  canvas.height = Math.round(image.height * factor);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas to draw the image on');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL('image/png');
  return url.slice(url.indexOf(',') + 1);
}
