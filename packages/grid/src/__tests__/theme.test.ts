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

  it('draws hairline rows and the selected-row bar from tokens only', () => {
    const grid = readFileSync(join(SRC, 'DataGrid.vue'), 'utf8');
    const row = readFileSync(join(SRC, 'cells', 'GridRow.vue'), 'utf8');
    const cell = /\.grid-cell \{([^}]*)\}/.exec(row)?.[1] ?? '';
    expect(cell).not.toContain('border-right');
    expect(/\.grid-header \{([^}]*)\}/.exec(grid)?.[1]).toContain('border-bottom: 1px solid var(--border)');
    expect(/\.grid-cell\[aria-selected='true'\] \{([^}]*)\}/.exec(row)?.[1]).toContain(
      'background: var(--grid-selection)',
    );
    expect(row).toMatch(
      /\.grid-cell\[data-row-bar\][^{]*\{[^}]*box-shadow: inset 2px 0 0 var\(--grid-selection-border\)/,
    );
    expect(/\.grid-gutter \{([^}]*)\}/.exec(row)?.[1]).toContain('var(--text-3)');
    const header = readFileSync(join(SRC, 'header', 'HeaderCell.vue'), 'utf8');
    expect(/\.grid-header-name \{([^}]*)\}/.exec(header)?.[1]).toMatch(
      /font-weight: 500;[^}]*color: var\(--muted-foreground\)|color: var\(--muted-foreground\)[^}]*font-weight: 500/,
    );
    expect(/\.grid-header-type \{([^}]*)\}/.exec(header)?.[1]).toContain('color: var(--text-3)');
  });

  it('edges the frozen block (gutter and pinned columns) with a line hairline, as cells have no vertical borders', () => {
    const grid = readFileSync(join(SRC, 'DataGrid.vue'), 'utf8');
    const edge = /\.grid-frozen::after \{([^}]*)\}/.exec(grid)?.[1] ?? '';
    for (const declaration of [
      'position: absolute',
      'top: 0',
      'right: 0',
      'bottom: 0',
      'width: 1px',
      'background: var(--border)',
      'pointer-events: none',
    ])
      expect(edge, declaration).toContain(declaration);
  });

  it("gives the editors surface-1 and the control radius, and one line, the control's own", () => {
    for (const file of ['CellEditor.vue', 'PopoverEditor.vue']) {
      const css = styles(join(SRC, 'editing', file));
      expect(css, file).toContain('background: var(--card)');
      expect(css, file).toContain('border-radius: var(--suite-radius-control)');
      // A border here would sit beside the input's or select's own (line-strong) border: a double hairline.
      expect(css, file).not.toMatch(/\bborder:/);
    }
    for (const file of ['TextEditor.vue', 'EnumEditor.vue']) {
      expect(readFileSync(join(SRC, 'editing', 'editors', file), 'utf8'), file).not.toMatch(
        /rounded-none|border-0/,
      );
    }
  });
});
