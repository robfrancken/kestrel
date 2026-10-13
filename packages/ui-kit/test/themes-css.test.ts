// @vitest-environment node
/// <reference types="node" />
import { readFileSync } from 'node:fs';

import { THEME_GROUPS, type ResolvedTheme, type ThemeGroup } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { BUILTIN_THEMES } from '../src/themes';

// Theming design §3 and the T2 plan's Review Focus 1: styles.css is the first paint before scripts run, so its
// `:root` must be exactly Light and its `.dark` (over `:root`) exactly Dark, and Tailwind must map every token.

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

/** Every token of a theme as `[--custom-property, value]`. */
function variables(theme: ResolvedTheme): [string, string][] {
  return (Object.keys(THEME_GROUPS) as ThemeGroup[]).flatMap((group) => {
    const { prefix, keys } = THEME_GROUPS[group];
    const values = theme[group] as Record<string, string>;
    return keys.map((key): [string, string] => [`${prefix}${key}`, values[key] ?? '']);
  });
}

describe('styles.css matches the Light and Dark themes', () => {
  it.each(variables(BUILTIN_THEMES.light))(':root declares %s as Light does', (name, value) => {
    expect(root.get(name)).toBe(value);
  });

  const darkOverRoot = new Map([...root, ...dark]); // .dark only overrides what it redeclares
  it.each(variables(BUILTIN_THEMES.dark))('.dark over :root gives %s as Dark does', (name, value) => {
    expect(darkOverRoot.get(name)).toBe(value);
  });

  it.each(variables(BUILTIN_THEMES.light).map(([name]) => name))('@theme inline maps %s', (name) => {
    expect(themeInline.get(`--color-${name.slice(2)}`)).toBe(`var(${name})`);
  });

  it('declares --warning and --success in both blocks', () => {
    for (const block of [root, dark]) {
      expect(block.has('--warning')).toBe(true);
      expect(block.has('--success')).toBe(true);
    }
  });
});
