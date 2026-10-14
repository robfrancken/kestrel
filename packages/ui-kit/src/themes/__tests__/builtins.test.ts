import { BUILTIN_THEME_IDS, type ThemeProblem } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { BUILTIN_THEMES, BUILTIN_VALIDATION } from '../builtins';
import { contrastRatio, parseColor, toOklch, type Rgba } from '../color';
import { LEGACY_PALETTE_IDS } from '../interim';
import { DESIGN_NON_TEXT_PAIRS, DESIGN_TEXT_PAIRS, validateTheme } from '../validate';

// Theming design §4 (TH5): every built-in passes the validator with no problems; the high-contrast ones at 7:1 with
// borders that must meet 3:1 too. The T2 plan's Review Focus 4: production stays red in every built-in.
// Design-language D2: the legacy palettes keep passing the theming spec's rules, not yet the design language's, until
// D5 writes them on the ladder (D5 deletes that branch).

const DESIGN_PAIRS = new Set(
  [...DESIGN_TEXT_PAIRS, ...DESIGN_NON_TEXT_PAIRS].map(([key, against]) => `${key}/${against}`),
);

/** A problem from a rule the design language added (D2). */
const isDesignRule = (p: ThemeProblem): boolean =>
  DESIGN_PAIRS.has(`${p.key}/${p.against}`) ||
  p.code === 'envWash' ||
  (p.code === 'envContrast' && p.key.endsWith('-text')) ||
  (p.code === 'envHue' && p.key === 'env.production-text');

const parse = (value: string): Rgba => {
  const color = parseColor(value);
  if (!color) throw new Error(`"${value}" did not parse`);
  return color;
};

describe.each(BUILTIN_THEME_IDS)('the %s theme', (id) => {
  const theme = BUILTIN_THEMES[id];

  it('passes the validator', () => {
    const { problems } = validateTheme(theme, theme, BUILTIN_VALIDATION[id]);
    expect(problems).toEqual([]);
  });

  it.runIf(LEGACY_PALETTE_IDS.has(id))(
    'is held to the design language only once D5 lifts its exception',
    () => {
      const { problems } = validateTheme(theme, theme, { ...BUILTIN_VALIDATION[id], designRules: true });
      expect(problems.every(isDesignRule)).toBe(true);
    },
  );

  it('keeps production red, readable and visible', () => {
    const production = parse(theme.env.production);
    const { c, h } = toOklch(production);
    expect(h <= 40 || h >= 340, `hue ${h.toFixed(1)}`).toBe(true);
    expect(c).toBeGreaterThanOrEqual(0.1);
    expect(contrastRatio(parse(theme.env['production-foreground']), production)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(production, parse(theme.tokens.background))).toBeGreaterThanOrEqual(3);
  });
});

describe('validation options', () => {
  it('hold the high-contrast themes to 7:1 text and 3:1 borders', () => {
    for (const id of ['hc-light', 'hc-dark'] as const) {
      expect(BUILTIN_VALIDATION[id]).toEqual({ textRatio: 7, decorativeBorders: false });
    }
  });

  it('use the defaults for the others', () => {
    for (const id of BUILTIN_THEME_IDS.filter((id) => !id.startsWith('hc-'))) {
      expect(BUILTIN_VALIDATION[id]).toEqual({});
    }
  });
});
