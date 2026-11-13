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
// production tint is CSS derived from each theme's tokens, so it is measured here for every built-in.

const ENVIRONMENTS = ['local', 'development', 'testing', 'staging', 'production'] as const;

const light = declarations(':root');
const dark = new Map([...light, ...declarations('.dark')]); // .dark only overrides what it redeclares

/**
 * A token's colour, following what styles.css derives from other tokens: `var(--x)`, and
 * `color-mix(in srgb, var(--a) p%, var(--b) | transparent)`, which is --a at p% alpha over --b.
 */
function color(tokens: Map<string, string>, name: string): Rgba {
  const value = tokens.get(name) ?? '';
  const alias = /^var\((--[\w-]+)\)$/.exec(value);
  if (alias?.[1]) return color(tokens, alias[1]);
  const mix = /^color-mix\(in srgb, var\((--[\w-]+)\) ([\d.]+)%, (?:var\((--[\w-]+)\)|transparent)\)$/.exec(
    value,
  );
  if (mix?.[1] && mix[2]) {
    const top = color(tokens, mix[1]);
    const share = { ...top, a: (top.a * Number(mix[2])) / 100 };
    return mix[3] ? over(share, color(tokens, mix[3])) : share;
  }
  const parsed = parseColor(value);
  if (!parsed) throw new Error(`${name} is not a theme colour: "${value}"`);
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

// UI design pass §1b: a status badge's word sits on its tone's soft tint, and an icon tile draws an applet's accent on
// 8% (light) or 14% (dark) of itself. Badge text needs 4.5:1; an icon is a graphic, so 3:1 (WCAG 1.4.11).
const APPLETS = ['database', 'code', 'sites', 'review', 'deploy'] as const;

describe('v2 parts contrast', () => {
  for (const [theme, tokens, tint] of [
    ['Graphite Light', light, 0.08],
    ['Graphite', dark, 0.14],
  ] as const) {
    it.each(['success', 'warning', 'danger', 'info'] as const)(
      `--%s meets 4.5:1 on its soft tint in the ${theme} theme`,
      (tone) => {
        expect(ratio(tokens, `--${tone}`, `--${tone}-soft`)).toBeGreaterThanOrEqual(4.5);
      },
    );

    it(`the action pill's amber icon meets 3:1 on --primary in the ${theme} theme`, () => {
      expect(ratio(tokens, '--warning-inverse', '--primary')).toBeGreaterThanOrEqual(3);
    });

    it.each(APPLETS)(`the %s accent meets 3:1 on its icon tile in the ${theme} theme`, (applet) => {
      const accent = color(tokens, `--applet-${applet}`);
      const tile = over({ ...accent, a: tint }, color(tokens, '--background'));
      expect(contrastRatio(accent, tile)).toBeGreaterThanOrEqual(3);
    });
  }
});

// Board NebTable v2: a changed cell is tinted amber (#fef3c7 in light); its text and NULL still read on it.
describe('changed grid cells', () => {
  for (const [theme, tokens] of [
    ['Graphite Light', light],
    ['Graphite', dark],
  ] as const) {
    it(`--foreground and --grid-null meet 4.5:1 on --grid-dirty in the ${theme} theme`, () => {
      expect(ratio(tokens, '--foreground', '--grid-dirty')).toBeGreaterThanOrEqual(4.5);
      expect(ratio(tokens, '--grid-null', '--grid-dirty')).toBeGreaterThanOrEqual(4.5);
    });
  }
});

// Design-language design §3 item 5: production tints the whole title bar red (staging has the top line only), and
// every text on it keeps WCAG AA (the high-contrast themes their 7:1) in every built-in theme. The tint is a
// color-mix() rule in styles.css, evaluated here as the browser does.
describe('the production tint on the title bar', () => {
  const tinted = declarations('[data-env-tint]');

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

  // The breadcrumb's tiers (the current crumb, the connection, the separators), the chip's chevron and every focus
  // ring in the bar.
  it.each(['--accent-strong', '--muted-foreground', '--text-3', '--ring'])(
    'draws %s in the text colour',
    (token) => {
      expect(tinted.get(token)).toBe('var(--foreground)');
    },
  );

  it.each(BUILTIN_THEME_IDS)('keeps the title-bar text readable on the red in the %s theme', (id) => {
    const theme = BUILTIN_THEMES[id];
    const required = BUILTIN_VALIDATION[id].textRatio ?? 4.5;
    const tint = mix(
      parse(theme.env.production),
      parse(theme.tokens.sidebar),
      amount(theme.kind === 'dark' ? dark : light),
    );
    const text = parse(theme.tokens.foreground);
    expect(contrastRatio(text, tint), 'on the tint').toBeGreaterThanOrEqual(required);
    // The connection chip keeps its own soft surface over the tint.
    const chip = over(parse(theme.tokens['neutral-soft']), tint);
    expect(contrastRatio(text, chip), 'on the chip').toBeGreaterThanOrEqual(required);
  });
});
