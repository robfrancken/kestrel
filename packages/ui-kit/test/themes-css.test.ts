// @vitest-environment node
/// <reference types="node" />
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { BUILTIN_THEMES, themeVariables as variables } from '../src/themes';

// Theming design §3 and the T2 plan's Review Focus 1: styles.css is the first paint before scripts run, so its
// `:root` must be exactly Graphite Light and its `.dark` (over `:root`) exactly Graphite, the defaults
// (design-language design DL1), and Tailwind must map every token, the design language's included.

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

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
