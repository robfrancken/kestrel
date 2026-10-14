// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { declarations, stylesCss } from './css';

// Design-language design §2.1: the type scale at the default 13 px, every step scaled by appearance.uiFontSize
// (--suite-ui-font-size); weights 400 / 500 / 600 only; tabular figures; Lucide at stroke 1.75 (§2.4).

const theme = declarations('@theme inline');
const scaled = (px: number) => `calc(var(--suite-ui-font-size) * ${px} / 13)`;

describe('the type scale', () => {
  it.each([
    ['--text-caption', 11],
    ['--text-xs', 12],
    ['--text-data', 12.5],
    ['--text-lg', 15],
    ['--text-title', 15],
    ['--text-palette', 17],
    ['--text-screen', 20],
  ])('%s is %s px at the default size, scaled with the setting', (name, px) => {
    expect(theme.get(name)).toBe(scaled(px));
  });

  it('keeps the base step on the setting itself', () => {
    expect(theme.get('--text-sm')).toBe('var(--suite-ui-font-size)');
  });

  it.each(['--font-weight-bold', '--font-weight-extrabold', '--font-weight-black'])(
    '%s renders 600, the heaviest weight',
    (name) => {
      expect(theme.get(name)).toBe('600');
    },
  );
});

describe('the base layer', () => {
  const base = stylesCss.slice(stylesCss.indexOf('@layer base'));

  it('draws numbers as tabular figures', () => {
    expect(base).toMatch(/\bbody\s*\{[^}]*font-variant-numeric: tabular-nums;/);
  });

  it('draws Lucide icons at stroke 1.75', () => {
    expect(base).toMatch(/\.lucide\s*\{\s*stroke-width: 1\.75;\s*\}/);
  });
});
