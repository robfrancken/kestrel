// Colour maths for themes (theming design §4): parsing the two colour syntaxes themes use, OKLCH for the
// environment hue rule, and WCAG 2.x contrast. OKLab ↔ linear sRGB uses Björn Ottosson's matrices, as CSS does.

/** sRGB channels and alpha, 0–1, clipped to the sRGB gamut. */
export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Lightness 0–1, chroma ≥ 0, hue in degrees 0–360 (0 for greys), alpha 0–1. */
export interface Oklch {
  l: number;
  c: number;
  h: number;
  a: number;
}

const HEX = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/i;
const NUMBER = String.raw`(\d+(?:\.\d+)?|\.\d+)`;
const OKLCH = new RegExp(
  String.raw`^oklch\(\s*${NUMBER}(%?)\s+${NUMBER}\s+${NUMBER}(?:\s*/\s*${NUMBER}(%?))?\s*\)$`,
  'i',
);

const clip = (value: number): number => Math.min(1, Math.max(0, value));

const encode = (linear: number): number =>
  linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055;

const decode = (channel: number): number =>
  channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;

/** A number or percentage that must lie in 0–1 (lightness, alpha); null when it doesn't. */
function unit(value: string, percent: string): number | null {
  const number = Number(value) / (percent ? 100 : 1);
  return number <= 1 ? number : null;
}

function fromOklab(l: number, labA: number, labB: number, a: number): Rgba {
  const lms = [
    l + 0.3963377774 * labA + 0.2158037573 * labB,
    l - 0.1055613458 * labA - 0.0638541728 * labB,
    l - 0.0894841775 * labA - 1.291485548 * labB,
  ].map((value) => value ** 3) as [number, number, number];
  const [x, y, z] = lms;
  return {
    r: clip(encode(4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z)),
    g: clip(encode(-1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z)),
    b: clip(encode(-0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z)),
    a,
  };
}

function fromOklch(l: number, c: number, h: number, a: number): Rgba {
  const radians = (h * Math.PI) / 180;
  return fromOklab(l, c * Math.cos(radians), c * Math.sin(radians), a);
}

/** OKLab lightness and a, b of a colour's sRGB channels. */
function toOklab(color: Rgba): [l: number, a: number, b: number] {
  const [r, g, b] = [color.r, color.g, color.b].map(decode) as [number, number, number];
  const [x, y, z] = [
    0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b,
    0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b,
    0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b,
  ].map(Math.cbrt) as [number, number, number];
  return [
    0.2104542553 * x + 0.793617785 * y - 0.0040720468 * z,
    1.9779984951 * x - 2.428592205 * y + 0.4505937099 * z,
    0.0259040371 * x + 0.7827717662 * y - 0.808675766 * z,
  ];
}

/** '#rrggbb', '#rrggbbaa', 'oklch(L C H)' or 'oklch(L C H / A)'; null for anything else or out of range. */
export function parseColor(value: string): Rgba | null {
  const hex = HEX.exec(value);
  if (hex) {
    const [r, g, b, a] = hex.slice(1).map((part) => (part === undefined ? 255 : parseInt(part, 16)) / 255);
    return { r: r ?? 0, g: g ?? 0, b: b ?? 0, a: a ?? 1 };
  }
  const oklch = OKLCH.exec(value.trim());
  if (!oklch) return null;
  const [, l, lPercent = '', c, h, alpha, alphaPercent = ''] = oklch;
  const lightness = unit(l ?? '', lPercent);
  const opacity = alpha === undefined ? 1 : unit(alpha, alphaPercent);
  if (lightness === null || opacity === null) return null;
  return fromOklch(lightness, Number(c), Number(h), opacity);
}

export function toOklch(color: Rgba): Oklch {
  const [l, labA, labB] = toOklab(color);
  const c = Math.hypot(labA, labB);
  const h = c < 1e-6 ? 0 : ((Math.atan2(labB, labA) * 180) / Math.PI + 360) % 360;
  return { l, c, h, a: color.a };
}

/**
 * `color-mix(in oklab, a <amount>, b)` with `amount` in 0–1, as CSS computes it: OKLab channels premultiplied by
 * alpha, then interpolated (the title bar's environment tint, design-language design §3 item 5).
 */
export function mix(a: Rgba, b: Rgba, amount: number): Rgba {
  const alpha = a.a * amount + b.a * (1 - amount);
  if (alpha === 0) return { r: 0, g: 0, b: 0, a: 0 };
  const [first, second] = [toOklab(a), toOklab(b)];
  const [l, labA, labB] = first.map(
    (channel, i) => (channel * a.a * amount + (second[i] ?? 0) * b.a * (1 - amount)) / alpha,
  ) as [number, number, number];
  return fromOklab(l, labA, labB, alpha);
}

/** `top` alpha-composited over an opaque `bottom`, in sRGB as browsers blend. */
export function over(top: Rgba, bottom: Rgba): Rgba {
  const mix = (front: number, back: number): number => front * top.a + back * (1 - top.a);
  return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a: 1 };
}

const luminance = (color: Rgba): number =>
  0.2126 * decode(color.r) + 0.7152 * decode(color.g) + 0.0722 * decode(color.b);

/** WCAG 2.x contrast ratio, 1–21. `a` is composited over `b` (which must be opaque) first. */
export function contrastRatio(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(over(a, b)), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** '#rrggbb' of an opaque colour (alpha is ignored). */
export function toHex(color: Rgba): string {
  return `#${[color.r, color.g, color.b]
    .map((channel) =>
      Math.round(clip(channel) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}
