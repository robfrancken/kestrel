// Images built from database text (WP 5.9's flame graph, WP 5.8's ER diagram): a standalone SVG with the theme's
// colours written in, and a PNG drawn from it. Every label is the database server's text: callers pass it through
// escapeXml, and the SVG holds no script, foreignObject, link or external reference, so nothing in it runs or loads
// when it's opened (review of #182).

/** The colours of the theme on show, read from the tokens on `root`: `tokens` maps each colour to its CSS variable,
 *  and `fallback` gives one for a token the document doesn't define. */
export function tokenColors<K extends string>(
  tokens: Readonly<Record<K, string>>,
  fallback: Readonly<Record<K, string>>,
  root: Element = document.documentElement,
): Record<K, string> {
  const style = getComputedStyle(root);
  const colors = {} as Record<K, string>;
  for (const key of Object.keys(tokens) as K[])
    colors[key] = style.getPropertyValue(tokens[key]).trim() || fallback[key];
  return colors;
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

/** The widest and tallest PNG drawn, in px; a bigger image is scaled down to fit. */
export const PNG_MAX_SIDE = 8192;

/** The SVG drawn into a PNG at `scale` (at most `maxSide` wide and tall), as base64. */
export async function svgToPng(svg: string, scale = 2, maxSide = PNG_MAX_SIDE): Promise<string> {
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const factor = Math.min(scale, maxSide / image.width, maxSide / image.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * factor);
  canvas.height = Math.round(image.height * factor);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas to draw the image on');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL('image/png');
  return url.slice(url.indexOf(',') + 1);
}
