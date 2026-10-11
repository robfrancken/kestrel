import type { CellValue } from '@suite/contracts';
import type { VueWrapper } from '@vue/test-utils';
import { describe, expect, it, vi, type Mock } from 'vitest';
import { nextTick } from 'vue';

import { displayRowCount, overlayValue, rowOverlay } from '../editing/overlay';
import type { GridColumn, GridEditState } from '../types';
import { makeSource, render, useGridHarness } from './helpers';

// WP 1.9 item 6, acceptance criterion 5 (03 §9): editState renders dirty cells (a background and a corner
// marker), inserted rows after rowCount (a + in the gutter, their staged values) and deleted rows (struck
// through). Indicators are never colour alone.

useGridHarness();

const settle = async () => {
  for (let i = 0; i < 4; i++) await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

function editState(
  staged: Record<number, Record<string, CellValue>>,
  inserted: number[] = [],
  deleted: number[] = [],
): GridEditState & { spy: Mock<(row: number, key: string) => CellValue | undefined> } {
  const dirty = new Map<number, ReadonlySet<string>>(
    Object.entries(staged).map(([row, values]) => [Number(row), new Set(Object.keys(values))]),
  );
  const spy = vi.fn((row: number, key: string) => staged[row]?.[key]);
  return { dirty, inserted, deleted: new Set(deleted), valueAt: spy, spy };
}

describe('overlay (pure)', () => {
  const state = editState({ 2: { a: 'x' }, 10: { b: null } }, [10, 11], [4]);

  it('describes a row: inserted after rowCount, deleted, and its dirty columns', () => {
    expect(rowOverlay(state, 2, 10)).toMatchObject({ inserted: false, deleted: false });
    expect(rowOverlay(state, 2, 10).dirty?.has('a')).toBe(true);
    expect(rowOverlay(state, 4, 10)).toMatchObject({ inserted: false, deleted: true, dirty: null });
    expect(rowOverlay(state, 11, 10)).toMatchObject({ inserted: true, deleted: false });
    expect(rowOverlay(undefined, 2, 10)).toMatchObject({ inserted: false, deleted: false, dirty: null });
  });

  it('a clean row shares one object, so nothing about it changes', () => {
    expect(rowOverlay(state, 3, 10)).toBe(rowOverlay(state, 5, 10));
  });

  it('counts the inserted rows into the rows shown', () => {
    expect(displayRowCount(10, state)).toBe(12);
    expect(displayRowCount(10, undefined)).toBe(10);
  });

  it('the staged value wins, even a staged NULL; valueAt is asked only for dirty cells and inserted rows', () => {
    const valueAt = state.spy;
    valueAt.mockClear();
    expect(overlayValue(state, rowOverlay(state, 2, 10), 2, 'a', 'old')).toBe('x');
    expect(overlayValue(state, rowOverlay(state, 2, 10), 2, 'b', 'old')).toBe('old');
    expect(overlayValue(state, rowOverlay(state, 3, 10), 3, 'a', 'old')).toBe('old');
    expect(overlayValue(state, rowOverlay(state, 10, 10), 10, 'b', undefined)).toBeNull();
    expect(overlayValue(state, rowOverlay(state, 11, 10), 11, 'a', undefined)).toBeUndefined();
    expect(valueAt.mock.calls).toEqual([
      [2, 'a'],
      [10, 'b'],
      [11, 'a'],
    ]);
  });
});

describe('<DataGrid> edit-state overlay', () => {
  const COLUMNS: GridColumn[] = [
    { key: 'a', name: 'a', typeName: 'text', kind: 'text', nullable: true, width: 100 },
    { key: 'b', name: 'b', typeName: 'text', kind: 'text', nullable: true, width: 100 },
  ];

  async function setup(state: GridEditState, props: Record<string, unknown> = { rowNumbers: true }) {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const { source, load } = makeSource(5, COLUMNS);
    load(0, 5);
    const wrapper = await render(source, { editState: state, ...props });
    return wrapper;
  }

  const cell = (wrapper: VueWrapper, row: number, column: string) =>
    wrapper.get(`[data-row="${row}"] [role="gridcell"][data-column="${column}"]`);
  const gutter = (wrapper: VueWrapper, row: number) =>
    wrapper.get(`[data-pane="pinned"] [data-row="${row}"] [data-gutter]`);

  it('a dirty cell shows its staged value, a background and a corner marker', async () => {
    const wrapper = await setup(editState({ 1: { b: 'staged' } }));
    const dirty = cell(wrapper, 1, 'b');
    expect(dirty.text()).toBe('staged');
    expect(dirty.attributes('data-dirty')).toBe('');
    // The corner marker is the cell's ::after (no element per cell); the CSS is checked in the browser.
    expect(dirty.findAll('*').length).toBe(1);
    expect(cell(wrapper, 1, 'a').attributes('data-dirty')).toBeUndefined();
    expect(cell(wrapper, 1, 'a').findAll('*').length).toBe(1);
  });

  it('a staged NULL shows as NULL', async () => {
    const wrapper = await setup(editState({ 0: { a: null } }));
    expect(cell(wrapper, 0, 'a').text()).toBe('NULL');
  });

  it('inserted rows render after rowCount with a + in the gutter and their staged values', async () => {
    const wrapper = await setup(editState({ 5: { a: 'new' } }, [5, 6]));
    expect(wrapper.get('[data-testid="grid.viewport"]').attributes('aria-rowcount')).toBe('8');
    expect(gutter(wrapper, 5).text()).toBe('+');
    expect(gutter(wrapper, 6).text()).toBe('+');
    expect(gutter(wrapper, 4).text()).toBe('5');
    expect(wrapper.get('[data-pane="scroll"] [data-row="5"]').attributes('data-inserted')).toBe('');
    expect(cell(wrapper, 5, 'a').text()).toBe('new');
    expect(cell(wrapper, 6, 'b').text()).toBe('');
  });

  it('inserted rows show a gutter even without row numbers', async () => {
    const wrapper = await setup(editState({}, [5]), { rowNumbers: false });
    expect(gutter(wrapper, 5).text()).toBe('+');
  });

  it('deleted rows are struck through', async () => {
    const wrapper = await setup(editState({}, [], [2]));
    const row = wrapper.get('[data-pane="scroll"] [data-row="2"]');
    expect(row.attributes('data-deleted')).toBe('');
    expect(row.classes()).toContain('is-deleted');
    expect(wrapper.get('[data-pane="scroll"] [data-row="1"]').attributes('data-deleted')).toBeUndefined();
  });

  it('a new editState re-renders the overlay, asking valueAt only for the dirty cells', async () => {
    const first = editState({});
    const wrapper = await setup(first);
    const next = editState({ 3: { a: 'changed' } });
    await wrapper.setProps({ editState: next });
    await settle();
    expect(cell(wrapper, 3, 'a').text()).toBe('changed');
    expect(next.spy).toHaveBeenCalled();
    for (const [row, key] of next.spy.mock.calls) expect([row, key]).toEqual([3, 'a']);
  });

  it('a cell in an inserted row can be edited, and the edit names its row', async () => {
    const wrapper = await setup(editState({}, [5]));
    await cell(wrapper, 5, 'a').trigger('pointerdown', { button: 0 });
    window.dispatchEvent(new PointerEvent('pointerup'));
    const viewport = wrapper.get('[data-testid="grid.viewport"]').element as HTMLElement;
    viewport.focus();
    viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true, cancelable: true }));
    await settle();
    const input = document.body.querySelector<HTMLInputElement>('[data-testid="grid.editor.input"]')!;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
    expect(wrapper.emitted('edit')).toEqual([[{ row: 5, column: 'a', value: 'q' }]]);
  });

  it('a deleted row cannot be edited', async () => {
    const wrapper = await setup(editState({}, [], [2]));
    await cell(wrapper, 2, 'a').trigger('pointerdown', { button: 0 });
    window.dispatchEvent(new PointerEvent('pointerup'));
    const viewport = wrapper.get('[data-testid="grid.viewport"]').element as HTMLElement;
    viewport.focus();
    viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
    expect(document.body.querySelector('[data-testid="grid.editor.input"]')).toBeNull();
  });
});
