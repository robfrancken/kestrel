// @vitest-environment node
import { BUILTIN_THEME_IDS } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  BUILTIN_THEMES,
  BUILTIN_VALIDATION,
  contrastRatio,
  mix,
  over,
  parseColor,
  type Rgba,
} from '../src/themes';
import { declarations } from './css';

// The contrast of styles.css as the first paint shows it (WP 0.3, WP 3.6). The themes' validator covers the same
// pairs for every built-in (src/themes/__tests__/builtins.test.ts); this pins the CSS itself. The title bar's
// environment tint is CSS derived from each theme's tokens, so it is measured here for every built-in.

const ENVIRONMENTS = ['local', 'development', 'testing', 'staging', 'production'] as const;

const light = declarations(':root');
const dark = new Map([...light, ...declarations('.dark')]); // .dark only overrides what it redeclares

function color(tokens: Map<string, string>, name: string): Rgba {
  const parsed = parseColor(tokens.get(name) ?? '');
  if (!parsed) throw new Error(`${name} is not a theme colour: "${tokens.get(name)}"`);
  return parsed;
}

/** The ratio of `text` on `background`, a translucent background composited over --background first. */
function ratio(tokens: Map<string, string>, text: string, background: string): number {
  const page = color(tokens, '--background');
  return contrastRatio(color(tokens, text), over(color(tokens, background), page));
}

describe('environment badge contrast (WP 0.3 acceptance criterion 6, spec 03 §3)', () => {
  for (const [theme, tokens] of [
    ['Graphite Light', light],
    ['Graphite', dark],
  ] as const) {
    it.each(ENVIRONMENTS)(`%s badge text meets WCAG AA (4.5:1) in the ${theme} theme`, (environment) => {
      expect(ratio(tokens, `--env-${environment}-foreground`, `--env-${environment}`)).toBeGreaterThanOrEqual(
        4.5,
      );
    });
  }
});

// WP 3.6, A11Y-7: muted text (shortcut hints, details, the grid's NULL) was 4.3:1 on --muted in the light theme.
describe('muted text contrast', () => {
  for (const [theme, tokens] of [
    ['Graphite Light', light],
    ['Graphite', dark],
  ] as const) {
    it(`--muted-foreground meets 4.5:1 on --background and --muted in the ${theme} theme`, () => {
      expect(ratio(tokens, '--muted-foreground', '--background')).toBeGreaterThanOrEqual(4.5);
      expect(ratio(tokens, '--muted-foreground', '--muted')).toBeGreaterThanOrEqual(4.5);
    });

    // A11Y-8: the grid's NULL text, on the background, the alternate rows and a selected row.
    it(`--grid-null meets 4.5:1 on --background, --grid-row-alt and --grid-selection in the ${theme} theme`, () => {
      expect(ratio(tokens, '--grid-null', '--background')).toBeGreaterThanOrEqual(4.5);
      expect(ratio(tokens, '--grid-null', '--grid-row-alt')).toBeGreaterThanOrEqual(4.5);
      expect(ratio(tokens, '--grid-null', '--grid-selection')).toBeGreaterThanOrEqual(4.5);
      // A selected alternate row: --grid-selection over --grid-row-alt, itself over the page (both may be translucent).
      const alt = over(color(tokens, '--grid-row-alt'), color(tokens, '--background'));
      const selectedAlt = over(color(tokens, '--grid-selection'), alt);
      expect(contrastRatio(color(tokens, '--grid-null'), selectedAlt)).toBeGreaterThanOrEqual(4.5);
    });
  }
});

// Design-language design §3 item 5 and DL7 (amended 2026-10-19): production and staging tint the whole title bar in
// their cue colour, and every text on it keeps WCAG AA (the high-contrast themes their 7:1) in every built-in theme.
// The tint is a color-mix() rule in styles.css, evaluated here as the browser does.
describe('the environment tint on the title bar', () => {
  const tinted = declarations('[data-env-tint]');
  // The connection form's colour swatches (IdentitySection.vue), which tint staging's bar in place of its amber.
  const SWATCHES = ['#dc2626', '#d97706', '#16a34a', '#0891b2', '#2563eb', '#7c3aed', '#db2777', '#6b7280'];

  const parse = (value: string): Rgba => {
    const parsed = parseColor(value);
    if (!parsed) throw new Error(`"${value}" is not a theme colour`);
    return parsed;
  };
  /** How much of the cue colour goes into the frame, 0–1, in light (`:root`) or dark (`.dark`) themes. */
  const amount = (tokens: Map<string, string>): number => {
    const found = /^(\d+)%$/.exec(tokens.get('--env-tint-amount') ?? '');
    if (!found) throw new Error(`--env-tint-amount isn't a percentage: "${tokens.get('--env-tint-amount')}"`);
    return Number(found[1]) / 100;
  };

  it('mixes about a third of the cue colour into the frame', () => {
    expect(tinted.get('--env-tint')).toBe(
      'color-mix(in oklab, var(--env-tint-color) var(--env-tint-amount), var(--sidebar))',
    );
    for (const tokens of [light, dark]) {
      expect(amount(tokens)).toBeGreaterThanOrEqual(0.3);
      expect(amount(tokens)).toBeLessThanOrEqual(0.35);
    }
  });

  // The breadcrumb's tiers (the current crumb, the connection, the separators), the search field's text, the pickers'
  // chevrons and every focus ring in the bar.
  it.each(['--accent-strong', '--muted-foreground', '--text-3', '--ring'])(
    'draws %s in the text colour',
    (token) => {
      expect(tinted.get(token)).toBe('var(--foreground)');
    },
  );

  describe.each(BUILTIN_THEME_IDS)('in the %s theme', (id) => {
    const theme = BUILTIN_THEMES[id];
    const required = BUILTIN_VALIDATION[id].textRatio ?? 4.5;
    const cues = [
      ['staging', theme.env.staging],
      ['production', theme.env.production],
      ...SWATCHES.map((swatch) => [`a ${swatch} connection`, swatch]),
    ];

    it.each(cues)('keeps the title-bar text readable on the %s tint', (_cue, cue) => {
      const tint = mix(parse(cue), parse(theme.tokens.sidebar), amount(theme.kind === 'dark' ? dark : light));
      const text = parse(theme.tokens.foreground);
      expect(contrastRatio(text, tint), 'on the tint').toBeGreaterThanOrEqual(required);
      // The search field and the Project picker keep their own surface: surface-1, which shadcn's outline button
      // turns into the input colour at 30 % in dark themes, over the tint.
      const input = parse(theme.tokens.input);
      const field = over(
        theme.kind === 'dark' ? { ...input, a: input.a * 0.3 } : parse(theme.tokens.card),
        tint,
      );
      expect(contrastRatio(text, field), 'on the search field').toBeGreaterThanOrEqual(required);
    });
  });
});
