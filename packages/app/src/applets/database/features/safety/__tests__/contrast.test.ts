// @vitest-environment node
/// <reference types="node" />
import { readFileSync } from 'node:fs';

import type { EnvironmentTag } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  accentContrast,
  blend,
  contrastRatio,
  parseColor,
  readableForeground,
  themeTokens,
} from '../composables/contrast';

// WP 2.6 item 3 and acceptance criterion 6: the environment and connection colours, measured against both themes
// (WCAG AA 4.5:1 for text, 3:1 for the badge as a UI component, spec 03 §9).

const ENVIRONMENTS: readonly EnvironmentTag[] = ['local', 'development', 'testing', 'staging', 'production'];
// The theme tokens as shipped (vitest stubs CSS imports, so read the file).
const css = readFileSync(new URL('../../../../../../../ui-kit/src/styles.css', import.meta.url), 'utf8');
const themes = themeTokens(css);
const token = (theme: 'light' | 'dark', name: string): string => {
  const value = themes[theme].get(name);
  if (!value) throw new Error(`${theme} theme has no ${name}`);
  return value;
};

/** The status bar draws `bg-muted/40` over the page background. */
const statusBar = (theme: 'light' | 'dark'): string =>
  blend(token(theme, '--muted'), token(theme, '--background'), 0.4);

describe('colour maths', () => {
  it('parses hex and oklch', () => {
    expect(parseColor('#ffffff')).toEqual([255, 255, 255]);
    expect(parseColor('oklch(1 0 0)')).toEqual([255, 255, 255]);
    expect(parseColor('oklch(0 0 0)')).toEqual([0, 0, 0]);
    // shadcn's dark background, oklch(0.145 0 0), is #0a0a0a.
    expect(parseColor('oklch(0.145 0 0)')).toEqual([10, 10, 10]);
  });

  it('computes known ratios', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#777777')).toBeCloseTo(1, 5);
    expect(contrastRatio('#dc2626', '#ffffff')).toBeCloseTo(4.83, 2);
  });
});

for (const theme of ['light', 'dark'] as const) {
  describe(`environment cues in the ${theme} theme`, () => {
    it.each(ENVIRONMENTS)('%s badge text meets AA on its fill', (env) => {
      const ratio = contrastRatio(token(theme, `--env-${env}`), token(theme, `--env-${env}-foreground`));
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    });

    it.each(ENVIRONMENTS)('%s badge stands out 3:1 from the status bar and the page', (env) => {
      expect(contrastRatio(token(theme, `--env-${env}`), statusBar(theme))).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(token(theme, `--env-${env}`), token(theme, '--background')),
      ).toBeGreaterThanOrEqual(3);
    });

    it('status bar text meets AA', () => {
      expect(contrastRatio(token(theme, '--muted-foreground'), statusBar(theme))).toBeGreaterThanOrEqual(4.5);
    });
  });
}

describe('connection colours', () => {
  it('always get a badge text colour that meets AA', () => {
    for (let r = 0; r <= 255; r += 51)
      for (let g = 0; g <= 255; g += 51)
        for (let b = 0; b <= 255; b += 17) {
          const color = `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
          expect(contrastRatio(color, readableForeground(color)), color).toBeGreaterThanOrEqual(4.5);
        }
  });

  it('measures an accent against both themes', () => {
    const backgrounds = { light: token('light', '--background'), dark: token('dark', '--background') };
    const yellow = accentContrast('#ffff00', backgrounds);
    expect(yellow.light.passes).toBe(false);
    expect(yellow.dark.passes).toBe(true);
    const red = accentContrast('#dc2626', backgrounds);
    expect(red.light.passes && red.dark.passes).toBe(true);
    expect(red.light.ratio).toBeCloseTo(4.83, 2);
  });
});
