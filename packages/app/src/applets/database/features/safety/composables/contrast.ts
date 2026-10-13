// WCAG 2.x contrast for the environment and connection colours (WP 2.6 item 3, spec 03 §3 and §9). Colours are
// '#rrggbb' or the 'oklch(L C H)' the theme tokens use.

export type Rgb = [number, number, number];

const clamp = (x: number): number => Math.min(1, Math.max(0, x));
const encode = (x: number): number => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
const decode = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

function oklchToRgb(l: number, c: number, hue: number): Rgb {
  const a = c * Math.cos((hue * Math.PI) / 180);
  const b = c * Math.sin((hue * Math.PI) / 180);
  const l1 = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m1 = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s1 = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l1 - 3.3077115913 * m1 + 0.2309699292 * s1,
    -1.2684380046 * l1 + 2.6097574011 * m1 - 0.3413193965 * s1,
    -0.0041960863 * l1 - 0.7034186147 * m1 + 1.707614701 * s1,
  ];
  return linear.map((x) => Math.round(clamp(encode(x)) * 255)) as Rgb;
}

export function parseColor(color: string): Rgb {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color.trim());
  if (hex) return hex.slice(1).map((part) => parseInt(part, 16)) as Rgb;
  const oklch = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)\s*\)$/i.exec(color.trim());
  if (oklch) {
    const lightness = Number(oklch[1]) / (oklch[2] ? 100 : 1);
    return oklchToRgb(lightness, Number(oklch[3]), Number(oklch[4]));
  }
  throw new Error(`Unsupported colour "${color}"`);
}

const toHex = (rgb: Rgb): string => `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`;

export function luminance(color: string): number {
  const [r, g, b] = parseColor(color).map((c) => decode(c / 255)) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** `color` drawn at `alpha` over `background`, as '#rrggbb'. */
export function blend(color: string, background: string, alpha: number): string {
  const top = parseColor(color);
  const bottom = parseColor(background);
  return toHex(top.map((c, i) => Math.round(c * alpha + (bottom[i] ?? 0) * (1 - alpha))) as Rgb);
}

/** Black or white, whichever reads better on `background`; either way at least 4.58:1. */
export function readableForeground(background: string): '#000000' | '#ffffff' {
  return contrastRatio(background, '#000000') >= contrastRatio(background, '#ffffff') ? '#000000' : '#ffffff';
}

/** An accent's contrast against each theme's background; UI components need 3:1. */
export function accentContrast(
  color: string,
  backgrounds: { light: string; dark: string },
): Record<'light' | 'dark', { ratio: number; passes: boolean }> {
  const measure = (background: string) => {
    const ratio = contrastRatio(color, background);
    return { ratio, passes: ratio >= 3 };
  };
  return { light: measure(backgrounds.light), dark: measure(backgrounds.dark) };
}

/** The custom properties of `:root` (light) and `.dark` (dark, over light) in a stylesheet. */
export function themeTokens(css: string): Record<'light' | 'dark', Map<string, string>> {
  const block = (selector: string): Map<string, string> => {
    const start = css.indexOf(`\n${selector} {`);
    if (start === -1) throw new Error(`No "${selector}" block`);
    const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('\n}', start));
    return new Map(
      [...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1] ?? '', (m[2] ?? '').trim()]),
    );
  };
  const light = block(':root');
  return { light, dark: new Map([...light, ...block('.dark')]) };
}
