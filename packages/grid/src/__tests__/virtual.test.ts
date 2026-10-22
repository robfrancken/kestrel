import type { VueWrapper } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import GridRow from '../cells/GridRow.vue';
import { layoutColumns } from '../columns';
import { gridMetrics } from '../metrics';
import { MAX_SCROLL_HEIGHT, scrollTopFor } from '../virtual/scale';
import {
  flushFrames,
  makeColumns,
  makeSource,
  render,
  rowCanvasTop,
  rowsIn,
  scrollTo,
  useGridHarness,
  VIEWPORT,
} from './helpers';

// WP 1.9 item 1: rows and columns virtualized, placeholders while rows load, sticky header, gutter, pinned
// columns and alternate shading.

useGridHarness();

const HEADER_HEIGHT = gridMetrics(12, 'compact').headerHeight;
const ROW_HEIGHT = gridMetrics(12, 'compact').rowHeight;

describe('column layout', () => {
  it('splits pinned from scrolling columns, skips hidden ones and sums the widths', () => {
    const columns = makeColumns(5, 1);
    columns[2] = { ...columns[2]!, hidden: true };
    columns[3] = { ...columns[3]!, width: undefined };
    const layout = layoutColumns(columns, { defaultWidth: 150 });
    expect(layout.pinned.map((c) => c.key)).toEqual(['c0']);
    expect(layout.scrolling.map((c) => c.key)).toEqual(['c1', 'c3', 'c4']);
    expect(layout.scrolling.map((c) => c.width)).toEqual([100, 150, 100]);
    expect(layout.pinnedWidth).toBe(100);
    expect(layout.scrollingWidth).toBe(350);
  });

  it('applies local widths, order and hidden state over the columns', () => {
    const layout = layoutColumns(makeColumns(4), {
      defaultWidth: 150,
      state: { widths: { c1: 220 }, order: ['c3', 'c2', 'c1', 'c0'], hidden: new Set(['c2']) },
    });
    expect(layout.scrolling.map((c) => [c.key, c.width])).toEqual([
      ['c3', 100],
      ['c1', 220],
      ['c0', 100],
    ]);
  });

  describe('filling the width', () => {
    /** c0 and c2 have the owner's width (100); c1 and c3 have none and start at the default (150). */
    const columns = () => {
      const all = makeColumns(4);
      all[1] = { ...all[1]!, width: undefined };
      all[3] = { ...all[3]!, width: undefined };
      return all;
    };

    it('shares the spare width evenly among the columns with no width of their own', () => {
      const layout = layoutColumns(columns(), { defaultWidth: 150, fillWidth: 1000 });
      expect(layout.scrolling.map((c) => [c.key, c.width])).toEqual([
        ['c0', 100],
        ['c1', 400],
        ['c2', 100],
        ['c3', 400],
      ]);
      expect(layout.scrollingWidth).toBe(1000);
    });

    it('ends the last column exactly at the edge when the spare width does not divide evenly', () => {
      const layout = layoutColumns(columns(), { defaultWidth: 150, fillWidth: 1001 });
      expect(layout.scrolling.map((c) => c.width)).toEqual([100, 401, 100, 400]);
      expect(layout.scrollingWidth).toBe(1001);
    });

    it('keeps the widths the user chose and stretches the others', () => {
      const layout = layoutColumns(columns(), {
        defaultWidth: 150,
        fillWidth: 1000,
        state: { widths: { c1: 220 } },
      });
      expect(layout.scrolling.map((c) => [c.key, c.width])).toEqual([
        ['c0', 100],
        ['c1', 220],
        ['c2', 100],
        ['c3', 580],
      ]);
    });

    it('changes nothing when the columns already fill or overflow the width', () => {
      for (const fillWidth of [500, 300, 0]) {
        const layout = layoutColumns(columns(), { defaultWidth: 150, fillWidth });
        expect(layout.scrolling.map((c) => c.width)).toEqual([100, 150, 100, 150]);
        expect(layout.scrollingWidth).toBe(500);
      }
    });

    it('never stretches a pinned column', () => {
      const all = columns();
      all[1] = { ...all[1]!, pinned: true };
      const layout = layoutColumns(all, { defaultWidth: 150, fillWidth: 1000 });
      expect(layout.pinned.map((c) => [c.key, c.width])).toEqual([['c1', 150]]);
      expect(layout.pinnedWidth).toBe(150);
      expect(layout.scrolling.map((c) => [c.key, c.width])).toEqual([
        ['c0', 100],
        ['c2', 100],
        ['c3', 650],
      ]);
    });
  });
});

describe('<DataGrid> filling its width', () => {
  const unsized = (count: number) => makeColumns(count).map((column) => ({ ...column, width: undefined }));
  const canvasWidth = (wrapper: VueWrapper) =>
    (wrapper.get('.grid-canvas').element as HTMLElement).style.width;
  const headerWidths = (wrapper: VueWrapper) =>
    wrapper
      .findAll('[data-testid="grid.header.cell"]')
      .map((cell) => (cell.element as HTMLElement).style.width);

  it('stretches columns with no width so the last one ends at the viewport edge, without emitting a width', async () => {
    const { source, load } = makeSource(10, unsized(2));
    load(0, 10);
    const wrapper = await render(source);
    expect(canvasWidth(wrapper)).toBe(`${VIEWPORT.width}px`);
    expect(headerWidths(wrapper)).toEqual(['400px', '400px']);
    expect(wrapper.emitted('column-resize')).toBeUndefined();
  });

  it('leaves the row-number gutter out of the shared width', async () => {
    const { source, load } = makeSource(10, unsized(2));
    load(0, 10);
    const wrapper = await render(source, { rowNumbers: true });
    const gutter = (wrapper.get('.grid-gutter-head').element as HTMLElement).style.width;
    expect(gutter).toBe('40px');
    expect(canvasWidth(wrapper)).toBe(`${VIEWPORT.width}px`);
    expect(headerWidths(wrapper)).toEqual(['380px', '380px']);
  });

  it('follows the viewport when it is resized', async () => {
    const observers: { cb: ResizeObserverCallback; el?: Element }[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private entry: { cb: ResizeObserverCallback; el?: Element };
        constructor(cb: ResizeObserverCallback) {
          this.entry = { cb };
          observers.push(this.entry);
        }
        observe(el: Element) {
          this.entry.el = el;
        }
        unobserve() {}
        disconnect() {}
      },
    );
    const { source, load } = makeSource(10, unsized(2));
    load(0, 10);
    const wrapper = await render(source);
    const viewport = wrapper.get('[data-testid="grid.viewport"]').element;
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000);
    for (const { cb, el } of observers) if (el === viewport) cb([], {} as ResizeObserver);
    await nextTick();
    expect(canvasWidth(wrapper)).toBe('1000px');
    expect(headerWidths(wrapper)).toEqual(['500px', '500px']);
  });
});

describe('<DataGrid> virtualization (WP 1.9 item 1)', () => {
  it('puts only the visible rows and columns in the DOM', async () => {
    const columns = makeColumns(50);
    const { source, load } = makeSource(100_000, columns);
    load(0, 100);
    const wrapper = await render(source);
    const rows = rowsIn(wrapper, 'scroll');
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.length).toBeLessThan(40);
    const cells = rows[0]!.findAll('[role="gridcell"]');
    expect(cells.length).toBeGreaterThan(5);
    expect(cells.length).toBeLessThan(20);
    expect(cells[0]!.text()).toBe('c0:0');
    expect(wrapper.findAll('[role="columnheader"]').length).toBeLessThan(20);
  });

  it('moves the window when scrolled', async () => {
    const columns = makeColumns(50);
    const { source, load } = makeSource(100_000, columns);
    load(0, 100);
    load(5_000, 5_100);
    const wrapper = await render(source);
    await scrollTo(wrapper, ROW_HEIGHT * 5_010, 100 * 20);
    const rows = rowsIn(wrapper, 'scroll');
    const indexes = rows.map((row) => Number(row.attributes('data-row')));
    expect(indexes).toContain(5_010);
    expect(Math.min(...indexes)).toBeGreaterThan(4_980);
    const keys = rows[0]!.findAll('[role="gridcell"]').map((cell) => cell.attributes('data-column'));
    expect(keys).toContain('c22');
    expect(keys).not.toContain('c0');
  });

  it('renders only the rows that come into view when scrolled, not the ones already on screen', async () => {
    // A row is its own component taking values that stay the same while it's on screen, so a scroll frame renders
    // the few rows it brings in, not the whole window (ROB-170). The first scroll also flips the virtualizers'
    // isScrolling, which must not hand the rows a new columns array either.
    const columns = makeColumns(50, 1);
    const { source, load } = makeSource(100_000, columns);
    load(0, 200);
    const wrapper = await render(source);
    const rendered = () =>
      new Map(wrapper.findAllComponents(GridRow).map((row) => [row.vm.$, row.vm.$.subTree] as const));
    const before = rendered();
    await scrollTo(wrapper, ROW_HEIGHT * 3);
    const after = rendered();
    const kept = [...after.keys()].filter((instance) => before.has(instance));
    expect(kept.length).toBeGreaterThan(10);
    expect(kept.length).toBeLessThan(after.size);
    for (const instance of kept) expect(after.get(instance)).toBe(before.get(instance));
  });

  it('listens for scroll once, for both axes', async () => {
    // A browser runs microtasks between an event's listeners, so with a listener per virtualizer the grid
    // re-rendered after the first and the second's scroll read forced a layout of the new rows (#86 follow-up).
    const add = vi.spyOn(HTMLElement.prototype, 'addEventListener');
    const columns = makeColumns(50);
    const { source, load } = makeSource(100_000, columns);
    load(0, 100);
    const wrapper = await render(source);
    const viewport = wrapper.get('[data-testid="grid.viewport"]').element;
    const scrolls = add.mock.contexts.filter(
      (el, i) => el === viewport && add.mock.calls[i]![0] === 'scroll',
    );
    expect(scrolls).toHaveLength(1);
  });

  it('renders placeholder rows while rows are missing, then real cells when version bumps', async () => {
    const columns = makeColumns(5);
    const { source, load } = makeSource(1_000, columns);
    const wrapper = await render(source);
    const placeholders = wrapper.findAll('[data-pane="scroll"] [data-row][data-placeholder]');
    expect(placeholders.length).toBeGreaterThan(5);
    expect(wrapper.findAll('[role="gridcell"]').length).toBe(0);
    load(0, 50);
    await nextTick();
    expect(wrapper.findAll('[data-pane="scroll"] [data-row][data-placeholder]').length).toBe(0);
    expect(wrapper.get('[data-pane="scroll"] [data-row="3"] [data-column="c1"]').text()).toBe('c1:3');
  });

  it('calls ensureRange once per frame for the visible rows plus overscan', async () => {
    const columns = makeColumns(5);
    const { source, ensureRange } = makeSource(1_000_000, columns);
    const wrapper = await render(source);
    flushFrames();
    expect(ensureRange).toHaveBeenCalledTimes(1);
    const [start, end] = ensureRange.mock.calls[0]!;
    expect(start).toBe(0);
    expect(end).toBeGreaterThan(20);
    ensureRange.mockClear();
    // 1,000,000 rows are past the browser's height cap: scroll to where row 1000 × step is at the top.
    const geometry = {
      rowCount: 1_000_000,
      rowHeight: ROW_HEIGHT,
      headerHeight: HEADER_HEIGHT,
      viewportHeight: VIEWPORT.height,
    };
    for (let step = 1; step <= 5; step++)
      await scrollTo(wrapper, scrollTopFor(geometry, ROW_HEIGHT * 1000 * step));
    flushFrames();
    expect(ensureRange).toHaveBeenCalledTimes(1);
    const [from, to] = ensureRange.mock.calls[0]!;
    expect(from).toBeLessThan(5_000);
    expect(to).toBeGreaterThan(5_010);
    expect(to - from).toBeLessThan(500);
  });

  it('has a header row with every visible column and a sticky header part', async () => {
    const { source } = makeSource(10, makeColumns(3));
    const wrapper = await render(source);
    const header = wrapper.get('[data-part="header"]');
    expect(header.classes()).toContain('grid-header');
    expect(header.findAll('[role="columnheader"] [data-part="name"]').map((cell) => cell.text())).toEqual([
      'c0',
      'c1',
      'c2',
    ]);
  });

  it('keeps pinned columns in their own pane while scrolling sideways', async () => {
    const columns = makeColumns(40, 2);
    const { source, load } = makeSource(100, columns);
    load(0, 100);
    const wrapper = await render(source);
    await scrollTo(wrapper, 0, 100 * 30);
    const pinnedRow = wrapper.get('[data-pane="pinned"] [data-row="0"]');
    expect(pinnedRow.findAll('[role="gridcell"]').map((cell) => cell.attributes('data-column'))).toEqual([
      'c0',
      'c1',
    ]);
    const scrollKeys = wrapper
      .get('[data-pane="scroll"] [data-row="0"]')
      .findAll('[role="gridcell"]')
      .map((cell) => cell.attributes('data-column'));
    expect(scrollKeys).not.toContain('c0');
    expect(scrollKeys).toContain('c32');
  });

  it('shows the row-number gutter only when asked', async () => {
    const { source, load } = makeSource(100, makeColumns(3));
    load(0, 100);
    const plain = await render(source);
    expect(plain.findAll('[data-gutter]').length).toBe(0);
    const numbered = await render(source, { rowNumbers: true });
    expect(numbered.get('[data-pane="pinned"] [data-row="4"] [data-gutter]').text()).toBe('5');
  });

  it('shades alternate rows only when asked', async () => {
    const { source, load } = makeSource(100, makeColumns(3));
    load(0, 100);
    const plain = await render(source);
    expect(plain.findAll('.is-alt').length).toBe(0);
    const striped = await render(source, { alternateRows: true });
    expect(striped.get('[data-pane="scroll"] [data-row="1"]').classes()).toContain('is-alt');
    expect(striped.get('[data-pane="scroll"] [data-row="2"]').classes()).not.toContain('is-alt');
  });

  it('takes its row height from the density', async () => {
    const { source, load } = makeSource(100, makeColumns(3));
    load(0, 100);
    const compact = await render(source, { density: 'compact' });
    expect(compact.get('[data-testid="grid.root"]').attributes('data-density')).toBe('compact');
    expect(compact.get('[data-pane="scroll"] [data-row="2"]').attributes('style')).toContain(
      `translateY(${2 * ROW_HEIGHT}px)`,
    );
    const comfortable = await render(source, { density: 'comfortable' });
    expect(comfortable.get('[data-pane="scroll"] [data-row="2"]').attributes('style')).toContain(
      `translateY(${2 * gridMetrics(12, 'comfortable').rowHeight}px)`,
    );
  });

  it('scrolls a result taller than the browser allows to its last row (C2 fix G4)', async () => {
    const columns = makeColumns(5);
    const { source, load } = makeSource(1_000_000, columns);
    load(999_900, 1_000_000);
    load(500_000, 500_100);
    const wrapper = await render(source);
    const canvas = wrapper.get('.grid-canvas').element as HTMLElement;
    const height = parseFloat(canvas.style.height);
    expect(height).toBeLessThanOrEqual(MAX_SCROLL_HEIGHT + 100);
    const rowTop = (row: number) =>
      rowCanvasTop(wrapper.get(`[data-pane="scroll"] [data-row="${row}"]`).element);

    // The very end: the last row is rendered, inside the canvas, flush with the viewport's bottom edge.
    const end = height - VIEWPORT.height;
    await scrollTo(wrapper, end);
    const indexes = rowsIn(wrapper, 'scroll').map((row) => Number(row.attributes('data-row')));
    expect(Math.max(...indexes)).toBe(999_999);
    const header =
      height -
      parseFloat(
        wrapper
          .get('.grid-body')
          .attributes('style')!
          .replace(/.*height:\s*/, ''),
      );
    expect(header + rowTop(999_999) + ROW_HEIGHT).toBeCloseTo(end + VIEWPORT.height, 0);
    expect(wrapper.get('[data-pane="scroll"] [data-row="999999"]').attributes('aria-rowindex')).toBe(
      '1000001',
    );
    expect(wrapper.get('[data-pane="scroll"] [data-row="999999"] [data-column="c1"]').text()).toBe(
      'c1:999999',
    );

    // Halfway down the scrollbar is halfway through the rows, and rows sit one row height apart.
    await scrollTo(wrapper, Math.round(end / 2));
    const middle = rowsIn(wrapper, 'scroll').map((row) => Number(row.attributes('data-row')));
    expect(middle.some((row) => Math.abs(row - 500_000) < 50)).toBe(true);
    const first = Math.min(...middle);
    expect(rowTop(first + 1) - rowTop(first)).toBe(ROW_HEIGHT);
    // The rows near the viewport are positioned inside the capped canvas, around the scroll position.
    expect(rowTop(first + 8)).toBeGreaterThan(Math.round(end / 2) - 200);
    expect(rowTop(first + 8)).toBeLessThan(Math.round(end / 2) + VIEWPORT.height);
  });

  it('leaves the rendered rows in place while scrolling within a block past the height cap', async () => {
    const { source, load } = makeSource(1_000_000, makeColumns(5));
    load(0, 2_000);
    const wrapper = await render(source);
    await scrollTo(wrapper, 2_000);
    const shown = rowsIn(wrapper, 'scroll').map((row) => Number(row.attributes('data-row')));
    const index = shown[Math.floor(shown.length / 2)]!;
    const row = () => wrapper.get(`[data-pane="scroll"] [data-row="${index}"]`).element as HTMLElement;
    const before = row().style.transform;
    const top = rowCanvasTop(row());
    await scrollTo(wrapper, 2_010);
    // One style per frame moves the rows (their block); each row's own transform is untouched (03 §12).
    expect(row().style.transform).toBe(before);
    expect(rowCanvasTop(row())).not.toBe(top);
  });

  it('moves the rows one pixel per wheel pixel past the height cap, and leaves the wheel alone below it', async () => {
    const wheel = async (wrapper: VueWrapper, init: WheelEventInit) => {
      const viewport = wrapper.get('[data-testid="grid.viewport"]').element as HTMLElement;
      const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
      // happy-dom's WheelEvent drops the modifier keys of its init.
      if (init.ctrlKey) Object.defineProperty(event, 'ctrlKey', { value: true });
      viewport.dispatchEvent(event);
      viewport.dispatchEvent(new Event('scroll'));
      await nextTick();
      await nextTick();
      return event;
    };
    const firstShown = (wrapper: VueWrapper) => {
      const viewport = wrapper.get('[data-testid="grid.viewport"]').element as HTMLElement;
      // The first row whose top edge is at or below the header, in viewport coordinates.
      return Math.min(
        ...rowsIn(wrapper, 'scroll')
          .map((row) => ({
            index: Number(row.attributes('data-row')),
            top: HEADER_HEIGHT + rowCanvasTop(row.element) - viewport.scrollTop,
          }))
          .filter((row) => row.top >= HEADER_HEIGHT)
          .map((row) => row.index),
      );
    };

    const { source, load } = makeSource(1_000_000, makeColumns(5));
    load(0, 2_000);
    const wrapper = await render(source);
    for (let i = 0; i < 5; i++)
      expect((await wheel(wrapper, { deltaY: 2 * ROW_HEIGHT })).defaultPrevented).toBe(true);
    expect(firstShown(wrapper)).toBe(10);
    // Line mode scrolls by rows; a pinch-zoom (Ctrl+wheel) is the browser's.
    await wheel(wrapper, { deltaY: 3, deltaMode: WheelEvent.DOM_DELTA_LINE });
    expect(firstShown(wrapper)).toBe(13);
    expect((await wheel(wrapper, { deltaY: 48, ctrlKey: true })).defaultPrevented).toBe(false);
    await wheel(wrapper, { deltaY: -1_000_000 });
    expect(firstShown(wrapper)).toBe(0);

    // Below the cap the grid adds no wheel listener at all: a non-passive one would delay every native scroll.
    const listen = vi.spyOn(HTMLElement.prototype, 'addEventListener');
    const small = makeSource(10_000, makeColumns(5));
    small.load(0, 100);
    const plain = await render(small.source);
    expect((await wheel(plain, { deltaY: 2 * ROW_HEIGHT })).defaultPrevented).toBe(false);
    const plainViewport = plain.get('[data-testid="grid.viewport"]').element;
    expect(
      listen.mock.calls.filter(([type], i) => type === 'wheel' && listen.mock.contexts[i] === plainViewport),
    ).toEqual([]);
  });

  it('keeps the rows on screen while more rows stream in past the cap (after a scrollbar drag)', async () => {
    const firstRow = (wrapper: VueWrapper) => {
      const viewport = wrapper.get('[data-testid="grid.viewport"]').element as HTMLElement;
      return Math.min(
        ...rowsIn(wrapper, 'scroll')
          .filter((row) => rowCanvasTop(row.element) >= viewport.scrollTop)
          .map((row) => Number(row.attributes('data-row'))),
      );
    };
    for (const [from, to] of [
      [1_000_000, 2_000_000],
      // Crossing the cap: 300,000 rows fit (7,200,000 px), 1,000,000 don't.
      [300_000, 1_000_000],
    ] as const) {
      const { source } = makeSource(from, makeColumns(5));
      const wrapper = await render(source);
      await scrollTo(wrapper, 3_000_000);
      const before = firstRow(wrapper);
      (source.rowCount as { value: number }).value = to;
      await nextTick();
      await scrollTo(
        wrapper,
        (wrapper.get('[data-testid="grid.viewport"]').element as HTMLElement).scrollTop,
      );
      expect(firstRow(wrapper)).toBe(before);
    }
  });

  it('keeps no row data of its own', async () => {
    const { source, load } = makeSource(1_000, makeColumns(3));
    load(0, 1_000);
    const getRow = vi.spyOn(source, 'getRow');
    const wrapper = await render(source);
    const reads = getRow.mock.calls.length;
    expect(reads).toBeGreaterThan(0);
    expect(reads).toBeLessThan(100);
    // A version bump re-reads the visible rows from the source rather than from a copy.
    (source.version as { value: number }).value++;
    await nextTick();
    expect(getRow.mock.calls.length).toBeGreaterThan(reads);
    expect(wrapper.exists()).toBe(true);
  });
});
