import { BUILTIN_THEME_IDS } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { BUILTIN_THEMES, BUILTIN_VALIDATION } from '../builtins';
import { contrastRatio, over, parseColor, toOklch, type Rgba } from '../color';
import { validateTheme } from '../validate';

// Theming design §4 (TH5) and design-language design §2.2: every built-in passes every validator rule with no
// problems, the design language's included; the high-contrast ones at 7:1 with borders that must meet 3:1 too. The T2
// plan's Review Focus 4 and D5's Review Focus 1: production stays red in every built-in, readable as a filled badge
// and as a pill on its wash, and visible on the panel and the frame.

const WHITE = { r: 1, g: 1, b: 1, a: 1 };
const BLACK = { r: 0, g: 0, b: 0, a: 1 };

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

  // The editor's current statement (and a read-only SQL preview, which highlights it) is drawn in surface-3: axe found
  // syntax colours that met their ratio on the panel but not there (D5, Task 5).
  it('keeps its syntax readable on the current statement', () => {
    const statement = over(parse(theme.editor['current-statement']), parse(theme.tokens.background));
    for (const token of ['keyword', 'string', 'number', 'function', 'comment', 'operator'] as const) {
      const ratio = contrastRatio(parse(theme.editor[token]), statement);
      expect(ratio, `editor.${token}`).toBeGreaterThanOrEqual(BUILTIN_VALIDATION[id].textRatio ?? 4.5);
    }
  });

  it('keeps production red, readable and visible', () => {
    const production = parse(theme.env.production);
    const { c, h } = toOklch(production);
    expect(h <= 40 || h >= 340, `hue ${h.toFixed(1)}`).toBe(true);
    expect(c).toBeGreaterThanOrEqual(0.1);
    expect(contrastRatio(parse(theme.env['production-foreground']), production)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(production, parse(theme.tokens.background))).toBeGreaterThanOrEqual(3);
  });

  // The filled pill (design-language design §3 item 5, amended 2026-10-19): production and staging draw their
  // -foreground on their colour, white or near-black, whichever stands out more (staging's amber takes near-black).
  it.each(['staging', 'production'] as const)(
    'fills the %s pill with white or near-black text, by contrast',
    (tag) => {
      const fill = parse(theme.env[tag]);
      const text = parse(theme.env[`${tag}-foreground`]);
      if (contrastRatio(WHITE, fill) >= contrastRatio(BLACK, fill)) {
        expect(theme.env[`${tag}-foreground`]).toBe('#ffffff');
      } else {
        expect(contrastRatio(text, BLACK), 'near-black: luminance under 5 %').toBeLessThan(2);
      }
      expect(contrastRatio(text, fill)).toBeGreaterThanOrEqual(4.5);
    },
  );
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
