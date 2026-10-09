import type { CellValue } from '@suite/contracts';
import { mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref, shallowRef } from 'vue';

import { layoutColumns } from '../columns';
import DataGrid from '../DataGrid.vue';
import type { GridColumn, RowSource } from '../types';

// WP 1.9 item 1: rows and columns virtualized, placeholders while rows load, sticky header, gutter, pinned
// columns and alternate shading.

const VIEWPORT = { width: 800, height: 240 };

function makeColumns(count: number, pinned = 0): GridColumn[] {
  return Array.from({ length: count }, (_, i) => ({
    key: `c${i}`,
    name: `c${i}`,
    typeName: 'text',
    kind: 'text' as const,
    width: 100,
    pinned: i < pinned,
  }));
}

/** A RowSource whose rows arrive only when the test says so. */
function makeSource(rowCount: number, columns: GridColumn[]) {
  const cache = new Map<number, readonly CellValue[]>();
  const version = ref(0);
  const ensureRange = vi.fn<(start: number, end: number) => Promise<void>>(() => Promise.resolve());
  const source: RowSource = {
    columns: shallowRef(columns),
    rowCount: ref(rowCount),
    complete: ref(true),
    version,
    getRow: (index) => cache.get(index),
    ensureRange,
  };
  return {
    source,
    ensureRange,
    load: (start: number, end: number) => {
      for (let row = start; row < end; row++)
        cache.set(
          row,
          columns.map((column) => `${column.key}:${row}`),
        );
      version.value++;
    },
  };
}

let frameQueue: FrameRequestCallback[] = [];
function flushFrames(): void {
  const callbacks = frameQueue;
  frameQueue = [];
  for (const cb of callbacks) cb(performance.now());
}

beforeEach(() => {
  frameQueue = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frameQueue.push(cb));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  // happy-dom has no layout: give every element the viewport's size so the virtualizers see a window.
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(VIEWPORT.width);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(VIEWPORT.height);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const wrappers: VueWrapper[] = [];
afterEach(() => {
  while (wrappers.length) wrappers.pop()?.unmount();
});

async function render(source: RowSource, props: Record<string, unknown> = {}) {
  const wrapper = mount(DataGrid, { props: { source, ...props }, attachTo: document.body });
  wrappers.push(wrapper);
  await nextTick();
  await nextTick();
  return wrapper;
}

const rowsIn = (wrapper: VueWrapper, pane: 'pinned' | 'scroll') =>
  wrapper.findAll(`[data-pane="${pane}"] [data-row]`);

async function scrollTo(wrapper: VueWrapper, top: number, left = 0) {
  const viewport = wrapper.get('[data-testid="grid.viewport"]').element as HTMLElement;
  viewport.scrollTop = top;
  viewport.scrollLeft = left;
  viewport.dispatchEvent(new Event('scroll'));
  await nextTick();
  await nextTick();
}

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
    await scrollTo(wrapper, 24 * 5_010, 100 * 20);
    const rows = rowsIn(wrapper, 'scroll');
    const indexes = rows.map((row) => Number(row.attributes('data-row')));
    expect(indexes).toContain(5_010);
    expect(Math.min(...indexes)).toBeGreaterThan(4_980);
    const keys = rows[0]!.findAll('[role="gridcell"]').map((cell) => cell.attributes('data-column'));
    expect(keys).toContain('c22');
    expect(keys).not.toContain('c0');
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
    for (let step = 1; step <= 5; step++) await scrollTo(wrapper, 24 * 1000 * step);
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
    expect(header.findAll('[role="columnheader"]').map((cell) => cell.text())).toEqual(['c0', 'c1', 'c2']);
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
      'translateY(48px)',
    );
    const comfortable = await render(source, { density: 'comfortable' });
    expect(comfortable.get('[data-pane="scroll"] [data-row="2"]').attributes('style')).toContain(
      'translateY(56px)',
    );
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
