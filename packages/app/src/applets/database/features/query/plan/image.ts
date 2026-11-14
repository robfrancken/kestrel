import type { ExplainPlan } from '@suite/contracts';

import { escapeXml, tokenColors } from '#app/shared/svg';
import { clipLabel, FLAME_ROW, flameHeight, flameRects, stepLabel } from './flame';
import { highlightsByNode, measureOf, type WidthBy } from './model';

// The flame graph as an image file (WP 5.9 plan Task F2b): a standalone SVG with the theme's colours written in; the
// PNG is drawn from it by shared/svg.ts. Every label is the database server's text: it is XML-escaped, and the SVG
// holds no script, foreignObject, link or external reference, so nothing in it runs or loads when it's opened (review
// of #182).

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
  return tokenColors(TOKENS, MISSING, root);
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
