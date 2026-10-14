// @vitest-environment node
/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

// Design-language design §2.1 and DL5 (Fontsource, §7 item 4): Geist and Geist Mono load from the installed packages,
// never the network, and block for their first paint instead of flashing the fallback.

const require = createRequire(import.meta.url);
const read = (relative: string): string => readFileSync(new URL(relative, import.meta.url), 'utf8');

interface Face {
  family: string;
  style: string;
  display: string;
  weight: string;
  src: string;
  range: string;
}

/** Every `@font-face` rule of a stylesheet, its descriptors unquoted. */
function faces(css: string): Face[] {
  return [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, body = '']) => {
    const get = (name: string): string =>
      (new RegExp(`${name}:\\s*([^;]+);`).exec(body)?.[1] ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^'|'$/g, '');
    return {
      family: get('font-family'),
      style: get('font-style'),
      display: get('font-display'),
      weight: get('font-weight'),
      src: get('src'),
      range: get('unicode-range').replace(/\s/g, ''),
    };
  });
}

/** The file a `src: url('…') format('woff2-variations')` names. */
const urlOf = (src: string): string => /^url\('([^']+)'\) format\('woff2-variations'\)$/.exec(src)?.[1] ?? '';

const PACKAGES = {
  Geist: '@fontsource-variable/geist',
  'Geist Mono': '@fontsource-variable/geist-mono',
} as const;
const STEMS = { Geist: 'geist', 'Geist Mono': 'geist-mono' } as const;
const SUBSETS = ['latin', 'latin-ext', 'cyrillic', 'cyrillic-ext', 'vietnamese'];
const EXPECTED = [
  ...SUBSETS.map((subset) => `Geist ${subset} normal`),
  ...[...SUBSETS, 'symbols2'].map((subset) => `Geist Mono ${subset} normal`),
  // The SQL editor draws comments in italic.
  'Geist Mono latin italic',
  'Geist Mono latin-ext italic',
].sort();

const fonts = faces(read('../src/fonts.css'));

describe('fonts.css', () => {
  it('declares the subsets the app draws, and only those', () => {
    const declared = fonts.map((face) => {
      const family = face.family as keyof typeof STEMS;
      const file = urlOf(face.src).split('/').pop() ?? '';
      const subset = file.replace(`${STEMS[family]}-`, '').replace(/-wght-(normal|italic)\.woff2$/, '');
      return `${face.family} ${subset} ${face.style}`;
    });
    expect(declared.sort()).toEqual(EXPECTED);
  });

  it.each(fonts.map((face) => [urlOf(face.src), face] as const))(
    '%s is Geist or Geist Mono, blocking, variable and inside the installed package',
    (url, face) => {
      expect(Object.keys(PACKAGES)).toContain(face.family);
      expect(face.display).toBe('block');
      expect(face.weight).toBe('100 900');
      expect(url.startsWith(`${PACKAGES[face.family as keyof typeof PACKAGES]}/files/`)).toBe(true);
      expect(require.resolve(url)).toMatch(/\.woff2$/);
    },
  );

  it.each(fonts.map((face) => [urlOf(face.src), face] as const))(
    '%s keeps the unicode-range the package gives that file',
    (url, face) => {
      const pkg = PACKAGES[face.family as keyof typeof PACKAGES];
      const sheet = face.style === 'italic' ? 'wght-italic.css' : 'wght.css';
      const upstream = faces(readFileSync(require.resolve(`${pkg}/${sheet}`), 'utf8'));
      const file = url.split('/').pop() ?? '';
      const match = upstream.find((candidate) => candidate.src.includes(`./files/${file}`));
      expect(match?.range).toBeTruthy();
      expect(face.range).toBe(match?.range);
    },
  );
});

describe('styles.css', () => {
  const css = read('../src/styles.css');

  it('imports fonts.css right after Tailwind', () => {
    expect(css).toMatch(/@import 'tailwindcss';\s*@import '\.\/fonts\.css';/);
  });

  it('puts Geist first in the UI stack and Geist Mono first in the mono stack, system fonts after', () => {
    expect(css).toMatch(/--suite-font-ui: 'Geist', system-ui,/);
    expect(css).toMatch(/--suite-font-mono:\s*'Geist Mono', ui-monospace,/);
  });
});
