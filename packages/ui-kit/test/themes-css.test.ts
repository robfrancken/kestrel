// @vitest-environment node
import { THEME_LADDER } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { BUILTIN_THEMES, SHAPE_RADII, shapeVariables, themeVariables as variables } from '../src/themes';
import { declarations, stylesCss as css } from './css';

// Theming design §3 and the T2 plan's Review Focus 1: styles.css is the first paint before scripts run, so its
// `:root` must be exactly Graphite Light and its `.dark` (over `:root`) exactly Graphite, the defaults
// (design-language design DL1), and Tailwind must map every token, the design language's included.

const root = declarations(':root');
const dark = declarations('.dark');
const themeInline = declarations('@theme inline');

describe('styles.css matches the Graphite Light and Graphite themes', () => {
  const light = variables(BUILTIN_THEMES['graphite-light']);
  it.each(light)(':root declares %s as Graphite Light does', (name, value) => {
    expect(root.get(name)).toBe(value);
  });

  const darkOverRoot = new Map([...root, ...dark]); // .dark only overrides what it redeclares
  it.each(variables(BUILTIN_THEMES.graphite))('.dark over :root gives %s as Graphite does', (name, value) => {
    expect(darkOverRoot.get(name)).toBe(value);
  });

  it('declares all 90 theme variables', () => {
    expect(light).toHaveLength(90);
  });

  it.each(light.map(([name]) => name))('@theme inline maps %s', (name) => {
    expect(themeInline.get(`--color-${name.slice(2)}`)).toBe(`var(${name})`);
  });

  it('declares --warning and --success in both blocks', () => {
    for (const block of [root, dark]) {
      expect(block.has('--warning')).toBe(true);
      expect(block.has('--success')).toBe(true);
    }
  });
});

// Design-language D2 (Review Focus 2): every ladder rung is a Tailwind colour. A rung that is a token of its own is
// mapped above; the others alias the shadcn token that holds them (THEME_LADDER). The spec's `accent` rung is
// `accent-strong`, so `bg-accent` stays shadcn's hover surface. The surface-2 rung is the page background, so it is
// bg-background; bg-surface-2 is the inset surface one step off a card (UI polish 2026-12-24).
describe('the ladder in Tailwind', () => {
  const ALIASES = {
    '--color-frame': 'var(--sidebar)',
    '--color-surface-1': 'var(--card)',
    '--color-surface-2': 'var(--suite-surface-inset)',
    '--color-surface-3': 'var(--accent)',
    '--color-line': 'var(--border)',
    '--color-line-strong': 'var(--input)',
    '--color-text': 'var(--foreground)',
    '--color-text-2': 'var(--muted-foreground)',
  };

  it.each(Object.entries(ALIASES))('%s is %s', (name, value) => {
    expect(themeInline.get(name)).toBe(value);
  });

  it.each(Object.entries(THEME_LADDER))('the %s rung is a colour on its token, %s', (rung, token) => {
    const name =
      rung === 'accent'
        ? '--color-accent-strong'
        : rung === 'surface-2'
          ? '--color-background'
          : `--color-${rung}`;
    expect(themeInline.get(name)).toBe(`var(--${token})`);
  });

  it('takes the inset surface one step off the card: the page background in light, --card in dark', () => {
    expect(root.get('--suite-surface-inset')).toBe(
      'color-mix(in srgb, var(--background), var(--foreground) 2%)',
    );
    expect(dark.get('--suite-surface-inset')).toBe('color-mix(in srgb, var(--card), var(--foreground) 5%)');
  });

  it("leaves --color-accent on shadcn's accent", () => {
    expect(themeInline.get('--color-accent')).toBe('var(--accent)');
  });
});

// Theming design §3, §10 and the T2 plan's Review Focus 5: until the app applies the chosen theme, the page doesn't
// paint Light's background over the window's, which the main process sets to the last theme's (no white flash). A
// start failure fills #app, and then shows on the stylesheet's own background.
describe('the first paint before a theme is applied', () => {
  it('leaves the body transparent while #app is empty and no theme is set', () => {
    const rule =
      /html:not\(\[data-theme\]\) body:has\(> #app:empty\)\s*\{\s*background-color: transparent;\s*\}/;
    const base = css.slice(css.indexOf('@layer base'));
    expect(base).toMatch(rule);
  });
});

// Design-language D5: Settings previews each shape with SHAPE_RADII, so it must be what styles.css declares for it.
describe("the shapes' radii", () => {
  const declared = { crisp: root, soft: new Map([...root, ...declarations(":root[data-shape='soft']")]) };

  it.each(Object.keys(SHAPE_RADII) as (keyof typeof SHAPE_RADII)[])('are styles.css’s for %s', (shape) => {
    for (const [name, value] of Object.entries(shapeVariables(shape))) {
      expect(declared[shape].get(name), name).toBe(value);
    }
  });
});
