import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { nextTick } from 'vue';

import { gridMetrics } from '../metrics';
import { makeColumns, makeSource, render, useGridHarness } from './helpers';

// C2 gap 9 (APP-3): the grid font settings. The app sets `--suite-grid-font-size` and `--suite-grid-font-family` on
// <html> (packages/app/src/services/theme.ts); the grid uses them for its text and derives its row height from
// the font size and the density.

useGridHarness();

const root = document.documentElement;
afterEach(() => {
  root.style.removeProperty('--suite-grid-font-size');
  root.style.removeProperty('--suite-grid-font-family');
});

/** Lets the MutationObserver on <html> run. */
const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  await nextTick();
};

describe('gridMetrics', () => {
  it("gives 31/36 px rows (ui-kit's --suite-row-height) and 46/51 px two-line headers at the default 12 px font", () => {
    expect(gridMetrics(12, 'compact')).toEqual({ rowHeight: 31, headerHeight: 46 });
    expect(gridMetrics(12, 'comfortable')).toEqual({ rowHeight: 36, headerHeight: 51 });
  });

  it('scales rows with the font: 16 px is 36 px compact', () => {
    expect(gridMetrics(16, 'compact').rowHeight).toBe(36);
  });

  it('fits two header lines at every font size: the name (and 18 px buttons), then the smaller type name', () => {
    for (const size of [8, 10, 12, 14, 18, 24, 32]) {
      const { headerHeight } = gridMetrics(size, 'compact');
      expect(headerHeight).toBeGreaterThanOrEqual(
        Math.max(18, Math.ceil(size * 1.3)) + Math.ceil(size * (10 / 12) * 1.3),
      );
      expect(gridMetrics(size, 'comfortable').headerHeight).toBeGreaterThan(headerHeight);
    }
  });

  it('grows rows with the font size, comfortable always taller than compact', () => {
    const small = gridMetrics(10, 'compact');
    const big = gridMetrics(18, 'compact');
    expect(big.rowHeight).toBeGreaterThan(31);
    expect(small.rowHeight).toBeLessThan(31);
    expect(gridMetrics(18, 'comfortable').rowHeight).toBeGreaterThan(big.rowHeight);
    // A row always fits the text with some room.
    for (const size of [8, 10, 12, 14, 18, 24, 32])
      expect(gridMetrics(size, 'compact').rowHeight).toBeGreaterThanOrEqual(Math.ceil(size * 1.4));
  });

  it('falls back to 12 px for a missing or nonsense size', () => {
    expect(gridMetrics(Number.NaN, 'compact')).toEqual(gridMetrics(12, 'compact'));
    expect(gridMetrics(0, 'compact')).toEqual(gridMetrics(12, 'compact'));
  });
});

describe('<DataGrid> font settings (APP-3)', () => {
  it('styles cells with the grid font variables, defaulting to the mono font at 12 px', () => {
    const vue = readFileSync(join(import.meta.dirname, '..', 'DataGrid.vue'), 'utf8');
    const rule = /\.grid-root \{([^}]*)\}/.exec(vue)?.[1] ?? '';
    expect(rule).toContain('font-family: var(--suite-grid-font-family, var(--suite-font-mono))');
    expect(rule).toContain('font-size: var(--suite-grid-font-size, 12px)');
  });

  it('widens the row-number gutter with the font, so big numbers are not clipped', async () => {
    root.style.setProperty('--suite-grid-font-size', '20px');
    const { source, load } = makeSource(10_000, makeColumns(3));
    load(0, 100);
    const wrapper = await render(source, { rowNumbers: true });
    const head = wrapper.get('.grid-gutter-head').attributes('style') ?? '';
    const width = Number(/width: (\d+)px/.exec(head)?.[1]);
    // Five digits of a 20 px mono font (about 0.6 em each) plus padding.
    expect(width).toBeGreaterThanOrEqual(5 * 20 * 0.6 + 16);
  });

  it('sizes the NULL badge and the foreign-key button relative to the font', () => {
    const vue = readFileSync(join(import.meta.dirname, '..', 'DataGrid.vue'), 'utf8');
    const nullRule = /\.grid-value\.is-null \{([^}]*)\}/.exec(vue)?.[1] ?? '';
    expect(nullRule).toContain('font-size');
    expect(nullRule).not.toMatch(/line-height: \d+px/);
    const follow = /\.grid-follow \{([^}]*)\}/.exec(vue)?.[1] ?? '';
    expect(follow).not.toMatch(/(width|height): \d+px/);
  });

  it('derives its row and header height from --suite-grid-font-size', async () => {
    root.style.setProperty('--suite-grid-font-size', '18px');
    const { source, load } = makeSource(100, makeColumns(3));
    load(0, 100);
    const wrapper = await render(source, { density: 'compact' });
    const { rowHeight, headerHeight } = gridMetrics(18, 'compact');
    const style = wrapper.get('[data-testid="grid.root"]').attributes('style');
    expect(style).toContain(`--grid-row-height: ${rowHeight}px`);
    expect(style).toContain(`--grid-header-height: ${headerHeight}px`);
    expect(wrapper.get('[data-pane="scroll"] [data-row="2"]').attributes('style')).toContain(
      `translateY(${2 * rowHeight}px)`,
    );
  });

  it('follows a font size change while mounted, and the virtualizer with it', async () => {
    const { source, load } = makeSource(100, makeColumns(3));
    load(0, 100);
    const wrapper = await render(source, { density: 'comfortable' });
    expect(wrapper.get('[data-pane="scroll"] [data-row="2"]').attributes('style')).toContain(
      'translateY(72px)',
    );
    root.style.setProperty('--suite-grid-font-size', '20px');
    await settle();
    const { rowHeight } = gridMetrics(20, 'comfortable');
    expect(wrapper.get('[data-testid="grid.root"]').attributes('style')).toContain(
      `--grid-row-height: ${rowHeight}px`,
    );
    expect(wrapper.get('[data-pane="scroll"] [data-row="2"]').attributes('style')).toContain(
      `translateY(${2 * rowHeight}px)`,
    );
  });
});
