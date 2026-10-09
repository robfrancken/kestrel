import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

// WP 1.9 item 11 (03 §3): the grid's colours come only from theme tokens (`--grid-*` and the shadcn tokens), so
// light, dark and any future theme restyle it. A hard-coded colour anywhere in its source fails this test.

// import.meta.url is an http URL under happy-dom; the directory name is the file path.
const SRC = join(import.meta.dirname, '..') + '/';
const COLOUR =
  /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|color)\(|(?<![\w-])(?:white|black|red|green|blue|gray|grey|silver|yellow|orange)(?![\w-])/i;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(path);
    return /\.(vue|css|ts)$/.test(entry.name) ? [path] : [];
  });
}

/** The parts of a file that can carry colours: <style> blocks of a .vue file, or a whole .css file. */
function styles(path: string): string {
  const text = readFileSync(path, 'utf8');
  if (path.endsWith('.css')) return text;
  if (path.endsWith('.vue'))
    return [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
  // TypeScript: inline style objects and class strings.
  return [...text.matchAll(/style|class/g)].length ? text : '';
}

describe('theme tokens', () => {
  it('finds the grid sources', () => {
    expect(sources(SRC).some((path) => path.endsWith('DataGrid.vue'))).toBe(true);
  });

  it('recognizes a hard-coded colour', () => {
    for (const line of [
      'color: #fff;',
      'background: rgb(0 0 0);',
      'border-color: white;',
      'fill: oklch(1 0 0);',
    ])
      expect(COLOUR.test(line), line).toBe(true);
    for (const line of ['white-space: nowrap;', 'color: var(--grid-null);', 'background: transparent;'])
      expect(COLOUR.test(line), line).toBe(false);
  });

  it('uses no hard-coded colours', () => {
    const offenders = sources(SRC).flatMap((path) =>
      styles(path)
        .split('\n')
        .filter((line) => !line.trim().startsWith('//') && !line.trim().startsWith('*') && COLOUR.test(line))
        .map((line) => `${path.slice(SRC.length)}: ${line.trim()}`),
    );
    expect(offenders).toEqual([]);
  });

  it('colours the grid with the --grid-* tokens', () => {
    const css = sources(SRC).map(styles).join('\n');
    for (const token of ['--grid-header', '--grid-gridline', '--grid-row-alt', '--grid-null'])
      expect(css).toContain(`var(${token})`);
  });
});
