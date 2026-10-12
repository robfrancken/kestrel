// @vitest-environment node
/// <reference types="node" />
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const ENVIRONMENTS = ['local', 'development', 'testing', 'staging', 'production'] as const;

/** Custom properties declared directly in the first `<selector> { … }` block. */
function declarations(selector: string): Map<string, string> {
  const start = css.indexOf(`\n${selector} {`);
  if (start === -1) throw new Error(`No "${selector}" block in styles.css`);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('\n}', start));
  const found = new Map<string, string>();
  for (const match of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    if (match[1] && match[2]) found.set(match[1], match[2].trim());
  }
  return found;
}

const light = declarations(':root');
const dark = new Map([...light, ...declarations('.dark')]); // .dark only overrides what it redeclares

/** WCAG 2.x relative luminance of a #rrggbb color. */
function luminance(hex: string): number {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) throw new Error(`Environment tokens must be #rrggbb colors, got "${hex}"`);
  const [r, g, b] = match.slice(1).map((part) => {
    const channel = parseInt(part, 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe('environment badge contrast (WP 0.3 acceptance criterion 6, spec 03 §3)', () => {
  it('computes known ratios', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
  });

  for (const [theme, tokens] of [
    ['light', light],
    ['dark', dark],
  ] as const) {
    it.each(ENVIRONMENTS)(`%s badge text meets WCAG AA (4.5:1) in the ${theme} theme`, (environment) => {
      const background = tokens.get(`--env-${environment}`);
      const text = tokens.get(`--env-${environment}-foreground`);
      expect(background, `--env-${environment}`).toBeDefined();
      expect(text, `--env-${environment}-foreground`).toBeDefined();
      expect(contrastRatio(background ?? '', text ?? '')).toBeGreaterThanOrEqual(4.5);
    });
  }
});

/** Relative luminance of a grey `oklch(L 0 0)`: with no chroma, OKLab's lightness cubed is the luminance. */
function greyLuminance(value: string): number {
  const match = /^oklch\(([\d.]+) 0 0\)$/.exec(value);
  if (!match?.[1]) throw new Error(`Expected a grey oklch(L 0 0), got "${value}"`);
  return Number(match[1]) ** 3;
}

const greyContrast = (a: string, b: string): number => {
  const [hi, lo] = [greyLuminance(a), greyLuminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

// WP 3.6, A11Y-7: muted text (shortcut hints, details, the grid's NULL) was 4.3:1 on --muted in the light theme.
describe('muted text contrast', () => {
  for (const [theme, tokens] of [
    ['light', light],
    ['dark', dark],
  ] as const) {
    it(`--muted-foreground meets 4.5:1 on --background and --muted in the ${theme} theme`, () => {
      const text = tokens.get('--muted-foreground') ?? '';
      expect(greyContrast(text, tokens.get('--background') ?? '')).toBeGreaterThanOrEqual(4.5);
      expect(greyContrast(text, tokens.get('--muted') ?? '')).toBeGreaterThanOrEqual(4.5);
    });

    // A11Y-8: the grid's NULL text, on the background and the alternate rows. A selected row's tint is lighter
    // than --grid-row-alt in light and darker in dark, so these two bound it.
    it(`--grid-null meets 4.5:1 on --background and --grid-row-alt in the ${theme} theme`, () => {
      const text = tokens.get('--grid-null') ?? '';
      expect(greyContrast(text, tokens.get('--background') ?? '')).toBeGreaterThanOrEqual(4.5);
      const alt = tokens.get('--grid-row-alt');
      if (alt?.endsWith(' 0 0)')) expect(greyContrast(text, alt)).toBeGreaterThanOrEqual(4.5);
      // A selected alternate row in light: --grid-selection over --grid-row-alt composites to #dbe8fb (measured by axe).
      if (theme === 'light') {
        const [hi, lo] = [luminance('#dbe8fb'), greyLuminance(text)].sort((x, y) => y - x) as [
          number,
          number,
        ];
        expect((hi + 0.05) / (lo + 0.05)).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});
