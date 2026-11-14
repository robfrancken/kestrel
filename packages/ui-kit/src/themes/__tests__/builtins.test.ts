import { BUILTIN_THEME_IDS } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { BUILTIN_THEMES, BUILTIN_VALIDATION } from '../builtins';
import { contrastRatio, over, parseColor, toOklch, type Rgba } from '../color';
import { validateTheme } from '../validate';

// Theming design §4 (TH5) and design-language design §2.2: every built-in passes every validator rule with no
// problems, the design language's included; the high-contrast ones at 7:1 with borders that must meet 3:1 too. The T2
// plan's Review Focus 4 and D5's Review Focus 1: production stays red in every built-in, readable as a filled badge
// and as a pill on its wash, and visible on the panel and the frame.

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

  // The info tone (CommonBadge) draws chart-1 on styles.css's --info-soft, chart-1 at 12% in a dark theme and 8% in a
  // light one: axe found Solarized Dark's under 4.5 on the page (dev run 2026-11-14).
  it('keeps information readable on its soft fill, on the page and on a card', () => {
    const info = parse(theme.tokens['chart-1']);
    const fill = { ...info, a: theme.kind === 'dark' ? 0.12 : 0.08 };
    for (const page of ['background', 'card'] as const) {
      const surface = over(parse(theme.tokens[page]), parse(theme.tokens.background));
      const ratio = contrastRatio(info, over(fill, surface));
      expect(ratio, page).toBeGreaterThanOrEqual(BUILTIN_VALIDATION[id].textRatio ?? 4.5);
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
