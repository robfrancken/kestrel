import type { Locator } from '@playwright/test';

// Colours as the page paints them: each surface under an element is drawn on a 1×1 canvas in turn, so a translucent
// fill or a color-mix() value comes out as the sRGB on screen.

/**
 * The WCAG contrast of an element's text on every surface under it, composited as the page paints them. With `until`,
 * the surfaces stop at the ancestor with that test id (the title bar's own colour, say); without it, at the root.
 */
export function paintedContrast(locator: Locator, until?: string): Promise<number> {
  return locator.evaluate((element, stop) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('no 2D canvas');
    const paint = (color: string): [number, number, number] => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
      return [r, g, b];
    };
    const layers: string[] = [];
    for (let node: Element | null = element; node; node = node.parentElement) {
      layers.unshift(getComputedStyle(node).backgroundColor);
      if (stop !== null && node.getAttribute('data-testid') === stop) break;
    }
    let background: [number, number, number] = [0, 0, 0];
    for (const layer of layers) background = paint(layer);
    const text = paint(getComputedStyle(element).color);
    const luminance = (rgb: [number, number, number]): number => {
      const [r, g, b] = rgb.map((channel) => {
        const c = channel / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      }) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [hi, lo] = [luminance(text), luminance(background)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  }, until ?? null);
}

/** An element's background hue in degrees, as the page paints it (0 for a grey). */
export function paintedHue(locator: Locator): Promise<number> {
  return locator.evaluate((element) => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('no 2D canvas');
    context.fillStyle = getComputedStyle(element).backgroundColor;
    context.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
    const max = Math.max(r, g, b);
    const span = max - Math.min(r, g, b);
    if (span === 0) return 0;
    const sector = max === r ? ((g - b) / span) % 6 : max === g ? (b - r) / span + 2 : (r - g) / span + 4;
    return (sector * 60 + 360) % 360;
  });
}
