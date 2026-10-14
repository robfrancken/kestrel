// @vitest-environment node
/// <reference types="node" />
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { contrastRatio, over, parseColor, type Rgba } from '../src/themes';

// The contrast of styles.css as the first paint shows it (WP 0.3, WP 3.6). The themes' validator covers the same
// pairs for every built-in (src/themes/__tests__/builtins.test.ts); this pins the CSS itself.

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
      // A selected alternate row: --grid-selection over --grid-row-alt.
      const selectedAlt = over(color(tokens, '--grid-selection'), color(tokens, '--grid-row-alt'));
      expect(contrastRatio(color(tokens, '--grid-null'), selectedAlt)).toBeGreaterThanOrEqual(4.5);
    });
  }
});
