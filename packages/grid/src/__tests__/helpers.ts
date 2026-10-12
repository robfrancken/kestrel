import type { CellValue } from '@suite/contracts';
import { mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, vi } from 'vitest';
import { nextTick, ref, shallowRef } from 'vue';

import DataGrid from '../DataGrid.vue';
import type { GridColumn, RowSource } from '../types';

// Shared fixtures for the <DataGrid> component tests: columns, a hand-fed RowSource, and a happy-dom harness
// with a fixed viewport and hand-cranked animation frames.

export const VIEWPORT = { width: 800, height: 240 };

export function makeColumns(count: number, pinned = 0): GridColumn[] {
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
export function makeSource(
  rowCount: number,
  columns: GridColumn[],
  cell: (column: GridColumn, row: number) => CellValue = (column, row) => `${column.key}:${row}`,
) {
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
          columns.map((column) => cell(column, row)),
        );
      version.value++;
    },
  };
}

let frameQueue: FrameRequestCallback[] = [];
export function flushFrames(): void {
  const callbacks = frameQueue;
  frameQueue = [];
  for (const cb of callbacks) cb(performance.now());
}

/** Registers the per-test stubs and cleanup; call once at the top of a test file. */
export function useGridHarness(): void {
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

  afterEach(() => {
    while (wrappers.length) wrappers.pop()?.unmount();
  });
}

const wrappers: VueWrapper[] = [];

export async function render(
  source: RowSource,
  props: Record<string, unknown> = {},
  slots: Record<string, string> = {},
) {
  const wrapper = mount(DataGrid, { props: { source, ...props }, slots, attachTo: document.body });
  wrappers.push(wrapper);
  await nextTick();
  await nextTick();
  return wrapper;
}

export const rowsIn = (wrapper: VueWrapper, pane: 'pinned' | 'scroll') =>
  wrapper.findAll(`[data-pane="${pane}"] [data-row]`);

export async function scrollTo(wrapper: VueWrapper, top: number, left = 0) {
  const viewport = wrapper.get('[data-testid="grid.viewport"]').element as HTMLElement;
  viewport.scrollTop = top;
  viewport.scrollLeft = left;
  viewport.dispatchEvent(new Event('scroll'));
  await nextTick();
  await nextTick();
}

const translateY = (el: Element | null | undefined) =>
  Number(/translateY\((-?[\d.]+)px\)/.exec((el as HTMLElement | null)?.style.transform ?? '')?.[1] ?? 0);

/** A rendered row's top inside the rows canvas: its own offset plus its block's (past the height cap). */
export const rowCanvasTop = (row: Element): number =>
  translateY(row) + translateY(row.closest('.grid-block'));
