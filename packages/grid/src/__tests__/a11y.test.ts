import type { SortSpec } from '@suite/contracts';
import type { VueWrapper } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import { sortAnnouncement } from '../a11y/announce';
import { DEFAULT_LABELS } from '../labels';
import { gridMetrics } from '../metrics';
import { makeColumns, makeSource, render, scrollTo, useGridHarness } from './helpers';

// WP 1.9 item 10 and acceptance criterion 8: the WAI-ARIA grid pattern over a virtualized DOM.

useGridHarness();

async function setup(props: Record<string, unknown> = {}) {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  const columns = makeColumns(30, 2);
  columns[5] = { ...columns[5]!, hidden: true };
  const { source, load } = makeSource(50_000, columns);
  load(0, 100);
  load(49_900, 50_000);
  const wrapper = await render(source, { rowNumbers: true, ...props });
  const grid = wrapper.get('[role="grid"]');
  const press = async (key: string, init: KeyboardEventInit = {}) => {
    grid.element.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
    );
    await nextTick();
  };
  return { wrapper, grid, press };
}

/** Lets the virtualizers react to a programmatic scroll, as the browser's scroll event would. */
async function afterScroll(wrapper: VueWrapper) {
  const viewport = wrapper.get('[role="grid"]').element as HTMLElement;
  await scrollTo(wrapper, viewport.scrollTop, viewport.scrollLeft);
}

describe('grid semantics', () => {
  // WP 3.6, A11Y-1: a pane part with no cells of its own is role="none", which allows no aria-rowindex.
  it('gives a presentational row part no row attributes', async () => {
    // Row numbers and no pinned columns: the pinned pane holds only the gutter.
    const { source, load } = makeSource(100, makeColumns(5, 0));
    load(0, 100);
    const wrapper = await render(source, { rowNumbers: true });
    const parts = wrapper.findAll('.grid-row[role="none"]');
    expect(parts.length).toBeGreaterThan(0);
    for (const part of parts) {
      expect(part.attributes('aria-rowindex')).toBeUndefined();
      expect(part.attributes('aria-busy')).toBeUndefined();
    }
  });

  it('the focusable scroll element is the grid, with the virtual size and a name', async () => {
    const { grid } = await setup();
    expect(grid.attributes('data-testid')).toBe('grid.viewport');
    expect(grid.attributes('tabindex')).toBe('0');
    expect(grid.attributes('aria-rowcount')).toBe('50001');
    expect(grid.attributes('aria-colcount')).toBe('29');
    expect(grid.attributes('aria-multiselectable')).toBe('true');
    expect(grid.attributes('aria-label')).toBe(DEFAULT_LABELS.gridName);
    // Tab moves between cells, so the grid says how to leave them (the keyboard hunt of 2026-11-18).
    expect(grid.attributes('aria-description')).toBe(DEFAULT_LABELS.gridDescription);
    expect(DEFAULT_LABELS.gridDescription).toContain('Escape');
  });

  it('each rendered row part is a row with the same aria-rowindex', async () => {
    const { wrapper } = await setup();
    const header = wrapper.get('[data-part="header"]');
    expect(header.attributes('role')).toBe('row');
    expect(header.attributes('aria-rowindex')).toBe('1');
    for (const pane of ['pinned', 'scroll']) {
      const row = wrapper.get(`[data-pane="${pane}"] [data-row="3"]`);
      expect(row.attributes('role')).toBe('row');
      expect(row.attributes('aria-rowindex')).toBe('5');
      expect(row.findAll('[role="gridcell"]').length).toBeGreaterThan(0);
    }
  });

  it('a pane without cells has no rows: only the gutter, which is hidden', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const { source, load } = makeSource(100, makeColumns(3));
    load(0, 100);
    const wrapper = await render(source, { rowNumbers: true });
    expect(wrapper.get('[data-pane="pinned"] [data-row="0"]').attributes('role')).toBe('none');
    expect(wrapper.get('[data-pane="scroll"] [data-row="0"]').attributes('role')).toBe('row');
  });

  it('placeholder rows are busy', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const { source } = makeSource(100, makeColumns(3));
    const wrapper = await render(source);
    expect(wrapper.get('[data-pane="scroll"] [data-row="0"]').attributes('aria-busy')).toBe('true');
  });

  it('cells and headers carry aria-colindex in display order; the gutter is hidden', async () => {
    const { wrapper } = await setup();
    const cols = (selector: string) =>
      wrapper
        .findAll(selector)
        .map((cell) => [cell.attributes('data-column'), cell.attributes('aria-colindex')]);
    expect(cols('[data-row="0"] [role="gridcell"]').slice(0, 5)).toEqual([
      ['c0', '1'],
      ['c1', '2'],
      ['c2', '3'],
      ['c3', '4'],
      ['c4', '5'],
    ]);
    // c5 is hidden: c6 is the sixth visible column.
    expect(cols('[data-row="0"] [role="gridcell"]')[5]).toEqual(['c6', '6']);
    expect(cols('[role="columnheader"]').slice(0, 3)).toEqual([
      ['c0', '1'],
      ['c1', '2'],
      ['c2', '3'],
    ]);
    expect(wrapper.get('[data-row="0"] [data-gutter]').attributes('aria-hidden')).toBe('true');
  });

  // 1.0 audit SR-2: the Filter, Column menu and Resize controls stay out of a column header's name.
  it('names a column header by its column name and type only', async () => {
    const { wrapper } = await setup();
    const header = wrapper.get('[role="columnheader"][data-column="c1"]');
    const ids = header.attributes('aria-labelledby')?.split(' ') ?? [];
    expect(ids).toHaveLength(2);
    const parts = ids.map((id) => document.getElementById(id));
    expect(parts.map((part) => part?.textContent)).toEqual(['c1', 'text']);
    for (const part of parts) expect(header.element.contains(part)).toBe(true);
    // Each header gets its own ids.
    const other = wrapper.get('[role="columnheader"][data-column="c2"]').attributes('aria-labelledby');
    expect(other).not.toBe(header.attributes('aria-labelledby'));
  });

  it('aria-activedescendant names the active cell, even after a jump far away', async () => {
    const { wrapper, grid, press } = await setup();
    expect(grid.attributes('aria-activedescendant')).toBeUndefined();
    await press('ArrowDown');
    const first = grid.attributes('aria-activedescendant');
    expect(first).toBeTruthy();
    expect(wrapper.get(`#${first}`).attributes('data-active')).toBeDefined();

    await press('End', { ctrlKey: true });
    await afterScroll(wrapper);
    const last = grid.attributes('aria-activedescendant');
    expect(last).toBeTruthy();
    const cell = wrapper.get(`#${last}`);
    expect(cell.attributes('data-column')).toBe('c29');
    expect(cell.element.closest('[data-row]')?.getAttribute('data-row')).toBe('49999');
  });

  it('only the active cell carries an id, so scrolling does no per-cell id work', async () => {
    const { wrapper, press } = await setup();
    expect(wrapper.findAll('[role="gridcell"][id]')).toHaveLength(0);
    await press('ArrowDown');
    expect(wrapper.findAll('[role="gridcell"][id]')).toHaveLength(1);
  });

  it('aria-activedescendant is cleared while the active cell is not rendered', async () => {
    const { wrapper, grid, press } = await setup();
    await press('ArrowDown');
    await scrollTo(wrapper, gridMetrics(12, 'compact').rowHeight * 20_000);
    expect(grid.attributes('aria-activedescendant')).toBeUndefined();
  });
});

describe('sort announcements', () => {
  const names = new Map([
    ['a', 'name'],
    ['b', 'created_at'],
  ]);
  const asc = (column: string): SortSpec => ({ column, direction: 'asc' });
  const desc = (column: string): SortSpec => ({ column, direction: 'desc' });

  it('describes the sort in words', () => {
    expect(sortAnnouncement([asc('a')], names, DEFAULT_LABELS)).toBe('Sorted by name, ascending');
    expect(sortAnnouncement([asc('a'), desc('b')], names, DEFAULT_LABELS)).toBe(
      'Sorted by name, ascending, then created_at, descending',
    );
    expect(sortAnnouncement([], names, DEFAULT_LABELS)).toBe('Sort removed');
    expect(sortAnnouncement([asc('zzz')], names, DEFAULT_LABELS)).toBe('Sorted by zzz, ascending');
  });

  it('a polite live region announces sort changes from the owner', async () => {
    const { wrapper } = await setup();
    const region = wrapper.get('[data-testid="grid.announcer"]');
    expect(region.attributes('aria-live')).toBe('polite');
    expect(region.text()).toBe('');
    await wrapper.setProps({ sort: [asc('c1')] });
    expect(region.text()).toBe('Sorted by c1, ascending');
    await wrapper.setProps({ sort: [] });
    expect(region.text()).toBe('Sort removed');
  });
});
