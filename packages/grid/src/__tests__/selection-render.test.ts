import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { VueWrapper } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import { gridMetrics } from '../metrics';
import { makeColumns, makeSource, render, scrollTo, useGridHarness } from './helpers';

// WP 1.9 item 4: mouse selection and how the selection renders. Only the cells in the DOM carry selection
// state; nothing is kept per cell.

useGridHarness();

async function setup(props: Record<string, unknown> = {}) {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  const columns = makeColumns(20, 1);
  const { source, load } = makeSource(100_000, columns);
  load(0, 200);
  load(5_000, 5_100);
  const wrapper = await render(source, { rowNumbers: true, ...props });
  return { wrapper, load };
}

const cell = (wrapper: VueWrapper, row: number, column: string) =>
  wrapper.get(`[data-row="${row}"] [role="gridcell"][data-column="${column}"]`);

interface SelectionChange {
  ranges: { rowStart: number; rowEnd: number; colStart: number; colEnd: number }[];
  active: { row: number; column: string } | null;
}
const last = (wrapper: VueWrapper) =>
  wrapper.emitted('selection-change')?.at(-1)?.[0] as SelectionChange | undefined;

const down = (wrapper: VueWrapper, row: number, column: string, init: PointerEventInit = {}) =>
  cell(wrapper, row, column).trigger('pointerdown', { button: 0, ...init });

describe('<DataGrid> mouse selection', () => {
  it('a click selects one cell and marks it active', async () => {
    const { wrapper } = await setup();
    await down(wrapper, 2, 'c3');
    expect(last(wrapper)).toEqual({
      ranges: [{ rowStart: 2, rowEnd: 3, colStart: 3, colEnd: 4 }],
      active: { row: 2, column: 'c3' },
    });
    const target = cell(wrapper, 2, 'c3');
    expect(target.attributes('data-active')).toBeDefined();
    expect(target.attributes('aria-selected')).toBe('true');
    expect(cell(wrapper, 2, 'c2').attributes('aria-selected')).toBe('false');
  });

  it('Shift+click extends from the active cell across the pinned/scrolling boundary', async () => {
    const { wrapper } = await setup();
    await down(wrapper, 1, 'c0');
    await down(wrapper, 3, 'c2', { shiftKey: true });
    expect(last(wrapper)).toEqual({
      ranges: [{ rowStart: 1, rowEnd: 4, colStart: 0, colEnd: 3 }],
      active: { row: 1, column: 'c0' },
    });
    expect(wrapper.findAll('[aria-selected="true"]')).toHaveLength(9);
  });

  it('Mod+click adds a range', async () => {
    const { wrapper } = await setup();
    await down(wrapper, 1, 'c1');
    await down(wrapper, 4, 'c4', { ctrlKey: true });
    expect(last(wrapper)).toMatchObject({
      ranges: [
        { rowStart: 1, rowEnd: 2, colStart: 1, colEnd: 2 },
        { rowStart: 4, rowEnd: 5, colStart: 4, colEnd: 5 },
      ],
      active: { row: 4, column: 'c4' },
    });
  });

  it('a drag extends the range while the pointer moves over cells, then stops at pointerup', async () => {
    const { wrapper } = await setup();
    await down(wrapper, 1, 'c1');
    await cell(wrapper, 2, 'c2').trigger('pointermove');
    await cell(wrapper, 3, 'c3').trigger('pointermove');
    expect(last(wrapper)?.ranges).toEqual([{ rowStart: 1, rowEnd: 4, colStart: 1, colEnd: 4 }]);
    window.dispatchEvent(new Event('pointerup'));
    await cell(wrapper, 5, 'c5').trigger('pointermove');
    expect(last(wrapper)?.ranges).toEqual([{ rowStart: 1, rowEnd: 4, colStart: 1, colEnd: 4 }]);
  });

  it('a drag keeps extending after the grid scrolls far away', async () => {
    const { wrapper } = await setup();
    await down(wrapper, 1, 'c1');
    await scrollTo(wrapper, gridMetrics(12, 'compact').rowHeight * 5_010);
    await cell(wrapper, 5_012, 'c2').trigger('pointermove');
    expect(last(wrapper)?.ranges).toEqual([{ rowStart: 1, rowEnd: 5_013, colStart: 1, colEnd: 3 }]);
    window.dispatchEvent(new Event('pointerup'));
    // Only the rendered cells carry selection state.
    const selected = wrapper.findAll('[aria-selected="true"]');
    expect(selected.length).toBeGreaterThan(0);
    expect(selected.length).toBeLessThan(80);
  });

  it('a gutter click selects the row; Shift extends and Mod adds rows', async () => {
    const { wrapper } = await setup();
    const gutter = (row: number) => wrapper.get(`[data-pane="pinned"] [data-row="${row}"] [data-gutter]`);
    await gutter(2).trigger('pointerdown', { button: 0 });
    expect(last(wrapper)?.ranges).toEqual([{ rowStart: 2, rowEnd: 3, colStart: 0, colEnd: 20 }]);
    expect(gutter(2).attributes('data-selected')).toBeDefined();
    await gutter(4).trigger('pointerdown', { button: 0, shiftKey: true });
    expect(last(wrapper)?.ranges).toEqual([{ rowStart: 2, rowEnd: 5, colStart: 0, colEnd: 20 }]);
    await gutter(7).trigger('pointerdown', { button: 0, ctrlKey: true });
    expect(last(wrapper)?.ranges).toHaveLength(2);
  });

  it('Mod+click on a header selects the column instead of sorting; Mod+Shift extends', async () => {
    const { wrapper } = await setup();
    const header = (key: string) => wrapper.get(`[role="columnheader"][data-column="${key}"]`);
    await header('c2').trigger('click', { ctrlKey: true });
    expect(wrapper.emitted('sort-change')).toBeUndefined();
    expect(last(wrapper)?.ranges).toEqual([{ rowStart: 0, rowEnd: 100_000, colStart: 2, colEnd: 3 }]);
    await header('c4').trigger('click', { ctrlKey: true, shiftKey: true });
    expect(last(wrapper)?.ranges).toEqual([{ rowStart: 0, rowEnd: 100_000, colStart: 2, colEnd: 5 }]);
    // A plain click still sorts.
    await header('c2').trigger('click');
    expect(wrapper.emitted('sort-change')).toHaveLength(1);
  });

  it('a right-click inside the selection keeps it; outside it selects the cell', async () => {
    const { wrapper } = await setup();
    await down(wrapper, 1, 'c1');
    await down(wrapper, 3, 'c3', { shiftKey: true });
    await down(wrapper, 2, 'c2', { button: 2 });
    expect(last(wrapper)?.ranges).toEqual([{ rowStart: 1, rowEnd: 4, colStart: 1, colEnd: 4 }]);
    await down(wrapper, 8, 'c8', { button: 2 });
    expect(last(wrapper)?.ranges).toEqual([{ rowStart: 8, rowEnd: 9, colStart: 8, colEnd: 9 }]);
  });

  it('hiding a column keeps the active cell on its column', async () => {
    const { wrapper } = await setup();
    await down(wrapper, 1, 'c5');
    await wrapper
      .get('[role="columnheader"][data-column="c2"] [data-testid="grid.header.menu"]')
      .trigger('click');
    await nextTick();
    const hide = document.body.querySelector<HTMLElement>('[data-testid="grid.columnMenu.hide"]');
    expect(hide).not.toBeNull();
    hide!.click();
    await nextTick();
    expect(last(wrapper)).toEqual({
      ranges: [{ rowStart: 1, rowEnd: 2, colStart: 5, colEnd: 6 }],
      active: { row: 1, column: 'c5' },
    });
    expect(cell(wrapper, 1, 'c5').attributes('data-active')).toBeDefined();
  });
});

/** The selectors of GridRow's rules that draw the selected-row bar (a 2 px inset in --grid-selection-border). */
const BAR_SELECTOR = (() => {
  const source = readFileSync(join(import.meta.dirname, '..', 'cells', 'GridRow.vue'), 'utf8');
  const css = [...source.matchAll(/<style scoped>([\s\S]*?)<\/style>/g)]
    .map((m) => m[1])
    .join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  return [...css.matchAll(/([^{}]+)\{[^}]*inset 2px 0 0 var\(--grid-selection-border\)/g)]
    .flatMap((m) => m[1]!.split(','))
    .map((selector) => selector.trim())
    .join(', ');
})();

/** The grid's root element (a bare VueWrapper types it `any`). */
const root = (wrapper: VueWrapper): Element => wrapper.element as Element;
/** The elements of a row (in either pane) that the bar rules paint. */
const bars = (wrapper: VueWrapper, row: number): Element[] =>
  [...root(wrapper).querySelectorAll(`[data-row="${row}"]`)].flatMap((el) => [
    ...el.querySelectorAll(BAR_SELECTOR),
  ]);
const allBars = (wrapper: VueWrapper): Element[] => [...root(wrapper).querySelectorAll(BAR_SELECTOR)];

describe('<DataGrid> selected-row bar', () => {
  it('finds the bar rules', () => {
    expect(BAR_SELECTOR).not.toBe('');
  });

  it('draws one bar, on the gutter, for a row selected while row numbers show', async () => {
    const { wrapper } = await setup();
    await wrapper
      .get('[data-pane="pinned"] [data-row="2"] [data-gutter]')
      .trigger('pointerdown', { button: 0 });
    const drawn = bars(wrapper, 2);
    expect(drawn).toHaveLength(1);
    expect(drawn[0]!.hasAttribute('data-gutter')).toBe(true);
    expect(allBars(wrapper)).toHaveLength(1);
  });

  it("draws it on the first column's cell when row numbers are off", async () => {
    const { wrapper } = await setup({ rowNumbers: false });
    const viewport = wrapper.get('[data-testid="grid.viewport"]').element;
    viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }));
    await nextTick();
    const drawn = bars(wrapper, 2);
    expect(drawn).toHaveLength(1);
    expect(drawn[0]!.getAttribute('data-column')).toBe('c0');
  });

  it('draws none for a selected cell in the first column, with or without row numbers', async () => {
    for (const rowNumbers of [true, false]) {
      const { wrapper } = await setup({ rowNumbers });
      await down(wrapper, 2, 'c0');
      expect(cell(wrapper, 2, 'c0').attributes('aria-selected')).toBe('true');
      expect(allBars(wrapper), `rowNumbers ${rowNumbers}`).toEqual([]);
    }
  });

  it('draws none for a selected first column', async () => {
    const { wrapper } = await setup();
    await wrapper.get('[role="columnheader"][data-column="c0"]').trigger('click', { ctrlKey: true });
    expect(cell(wrapper, 2, 'c0').attributes('aria-selected')).toBe('true');
    expect(allBars(wrapper)).toEqual([]);
  });
});
