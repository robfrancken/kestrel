import type { VueWrapper } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { nextTick } from 'vue';

import type { GridColumn } from '../types';
import { makeColumns, makeSource, render, useGridHarness } from './helpers';

// WP 1.9 item 3, acceptance criterion 7: the column header. Every change is an event; the grid never mutates
// its columns.

useGridHarness();

function columns(): GridColumn[] {
  const list = makeColumns(4);
  list[0] = { ...list[0]!, typeName: 'int8', isPrimaryKey: true };
  list[2] = { ...list[2]!, foreignKey: { schema: 'public', table: 'users', column: 'id' } };
  // Frozen: any attempt to mutate the owner's columns throws.
  return Object.freeze(list.map((column) => Object.freeze(column))) as GridColumn[];
}

async function grid(props: Record<string, unknown> = {}) {
  const cols = columns();
  const { source, load } = makeSource(100, cols);
  load(0, 100);
  const wrapper = await render(source, props);
  return { wrapper, cols };
}

const header = (wrapper: VueWrapper, key: string) =>
  wrapper.get(`[data-testid="grid.header.cell"][data-column="${key}"]`);

describe('<DataGrid> column header (WP 1.9 item 3)', () => {
  it('shows the name, a subtle type name and key icons', async () => {
    const { wrapper } = await grid();
    const id = header(wrapper, 'c0');
    expect(id.get('[data-part="name"]').text()).toBe('c0');
    expect(id.get('[data-part="type"]').text()).toBe('int8');
    expect(id.find('[data-icon="primary-key"]').exists()).toBe(true);
    expect(header(wrapper, 'c2').find('[data-icon="foreign-key"]').exists()).toBe(true);
    expect(header(wrapper, 'c1').find('[data-icon]').exists()).toBe(false);
  });

  it('puts the type name on its own line below the name (WP 1.9 §3, 2026-10-12)', async () => {
    const { wrapper } = await grid({ sort: [{ column: 'c0', direction: 'asc' }] });
    const cell = header(wrapper, 'c0');
    // Line 1: key icon, name, sort indicator and the header buttons; line 2: the type name alone.
    const title = cell.get('[data-part="title"]');
    expect(title.find('[data-icon="primary-key"]').exists()).toBe(true);
    expect(title.find('[data-part="name"]').exists()).toBe(true);
    expect(title.find('[data-sort]').exists()).toBe(true);
    expect(title.find('[data-testid="grid.header.filter"]').exists()).toBe(true);
    expect(title.find('[data-part="type"]').exists()).toBe(false);
    const lines = cell.findAll(':scope > [data-part]').map((part) => part.attributes('data-part'));
    expect(lines).toEqual(['title', 'type']);
  });

  it('shows the sort indicator from the sort prop, with positions in a multi-sort', async () => {
    const { wrapper } = await grid({
      sort: [
        { column: 'c1', direction: 'asc' },
        { column: 'c3', direction: 'desc' },
      ],
    });
    expect(header(wrapper, 'c1').get('[data-sort]').attributes('data-sort')).toBe('asc');
    expect(header(wrapper, 'c1').get('[data-sort]').text()).toContain('1');
    expect(header(wrapper, 'c3').get('[data-sort]').attributes('data-sort')).toBe('desc');
    expect(header(wrapper, 'c3').attributes('aria-sort')).toBe('descending');
    expect(header(wrapper, 'c0').find('[data-sort]').exists()).toBe(false);
  });

  it('click sorts and Shift+click adds to a multi-sort, emitting the full SortSpec[]', async () => {
    const { wrapper } = await grid({ sort: [{ column: 'c1', direction: 'asc' }] });
    await header(wrapper, 'c1').trigger('click');
    await header(wrapper, 'c2').trigger('click', { shiftKey: true });
    expect(wrapper.emitted('sort-change')).toEqual([
      [{ sort: [{ column: 'c1', direction: 'desc' }] }],
      [
        {
          sort: [
            { column: 'c1', direction: 'asc' },
            { column: 'c2', direction: 'asc' },
          ],
        },
      ],
    ]);
  });

  it('the filter affordance emits header-filter without sorting', async () => {
    const { wrapper } = await grid();
    await header(wrapper, 'c2').get('[data-testid="grid.header.filter"]').trigger('click');
    expect(wrapper.emitted('header-filter')).toEqual([[{ column: 'c2' }]]);
    expect(wrapper.emitted('sort-change')).toBeUndefined();
  });

  it('dragging the resize handle emits column-resize and shows the new width', async () => {
    const { wrapper, cols } = await grid();
    const handle = header(wrapper, 'c1').get('[data-testid="grid.header.resize"]');
    await handle.trigger('pointerdown', { clientX: 500, button: 0, pointerId: 1 });
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 560, pointerId: 1 }));
    await nextTick();
    expect(header(wrapper, 'c1').attributes('style')).toContain('width: 160px');
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: 560, pointerId: 1 }));
    await nextTick();
    expect(wrapper.emitted('column-resize')).toEqual([[{ column: 'c1', width: 160 }]]);
    expect(wrapper.emitted('sort-change')).toBeUndefined();
    expect(cols[1]!.width).toBe(100);
  });

  it('a cancelled resize restores the width and lets the header drag again', async () => {
    const { wrapper } = await grid();
    const handle = header(wrapper, 'c1').get('[data-testid="grid.header.resize"]');
    await handle.trigger('pointerdown', { clientX: 500, button: 0, pointerId: 1 });
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 560, pointerId: 1 }));
    await nextTick();
    window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1 }));
    await nextTick();
    expect(header(wrapper, 'c1').attributes('style')).toContain('width: 100px');
    expect(header(wrapper, 'c1').attributes('draggable')).toBe('true');
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 700, pointerId: 1 }));
    await nextTick();
    expect(header(wrapper, 'c1').attributes('style')).toContain('width: 100px');
    expect(wrapper.emitted('column-resize')).toBeUndefined();
  });

  it('double-clicking the resize handle autosizes from the visible rows', async () => {
    const { wrapper } = await grid();
    await header(wrapper, 'c1').get('[data-testid="grid.header.resize"]').trigger('dblclick');
    const [[event]] = wrapper.emitted('column-resize') as [[{ column: string; width: number }]];
    expect(event.column).toBe('c1');
    expect(event.width).toBeGreaterThanOrEqual(40);
    expect(event.width).not.toBe(100);
  });

  it('autosizes the header to its wider line, the name with its buttons or the type name, not both side by side', async () => {
    // Without a canvas, text measures 7 px a character; cells are empty, so the header decides.
    const cols = [
      { ...makeColumns(1)[0]!, key: 'short', name: 'n', typeName: 'character varying(255)' },
      { ...makeColumns(1)[0]!, key: 'long', name: 'a_long_column_name', typeName: 'int8' },
    ];
    const { source } = makeSource(0, cols);
    const wrapper = await render(source);
    for (const key of ['short', 'long'])
      await header(wrapper, key).get('[data-testid="grid.header.resize"]').trigger('dblclick');
    const widths = (wrapper.emitted('column-resize') as [{ column: string; width: number }][]).map(
      ([e]) => e,
    );
    // The type line is 10/12 of the font size: 22 × 7 × 10/12 ≈ 128 px, + 24 px padding.
    expect(widths[0]).toEqual({ column: 'short', width: 153 });
    // The name line: 18 × 7 px + 56 px of icons, sort indicator and buttons, + 24 px padding.
    expect(widths[1]).toEqual({ column: 'long', width: 206 });
  });

  it('dragging a header onto another emits column-reorder with the full order', async () => {
    const { wrapper } = await grid();
    await header(wrapper, 'c0').trigger('dragstart', { dataTransfer: null });
    await header(wrapper, 'c2').trigger('dragover', { clientX: 10 });
    await header(wrapper, 'c2').trigger('drop', { clientX: 10 });
    expect(wrapper.emitted('column-reorder')).toEqual([[{ order: ['c1', 'c2', 'c0', 'c3'] }]]);
    const keys = wrapper
      .findAll('[data-testid="grid.header.cell"]')
      .map((cell) => cell.attributes('data-column'));
    expect(keys).toEqual(['c1', 'c2', 'c0', 'c3']);
  });

  it('the column menu hides a column and shows it again through column-visibility', async () => {
    const { wrapper, cols } = await grid();
    await header(wrapper, 'c1').get('[data-testid="grid.header.menu"]').trigger('click');
    await nextTick();
    const hide = document.body.querySelector<HTMLElement>('[data-testid="grid.columnMenu.hide"]');
    expect(hide).not.toBeNull();
    hide!.click();
    await nextTick();
    expect(wrapper.emitted('column-visibility')).toEqual([[{ hidden: ['c1'] }]]);
    expect(wrapper.find('[data-testid="grid.header.cell"][data-column="c1"]').exists()).toBe(false);
    expect(cols[1]!.hidden).toBeUndefined();

    await header(wrapper, 'c0').get('[data-testid="grid.header.menu"]').trigger('click');
    await nextTick();
    const show = document.body.querySelector<HTMLElement>(
      '[data-testid="grid.columnMenu.column"][data-column="c1"]',
    );
    expect(show).not.toBeNull();
    show!.click();
    await nextTick();
    expect(wrapper.emitted('column-visibility')?.[1]).toEqual([{ hidden: [] }]);
    expect(wrapper.find('[data-testid="grid.header.cell"][data-column="c1"]').exists()).toBe(true);
  });

  it('the column menu pins a column into the frozen pane and unpins it through column-pin (DATA-5)', async () => {
    const { wrapper, cols } = await grid({ pinnable: true });
    const inPane = (key: string) =>
      wrapper
        .get(`[data-testid="grid.header.cell"][data-column="${key}"]`)
        .element.closest('.grid-header-frozen')
        ? 'pinned'
        : 'scroll';
    expect(inPane('c2')).toBe('scroll');
    await header(wrapper, 'c2').get('[data-testid="grid.header.menu"]').trigger('click');
    await nextTick();
    const pin = document.body.querySelector<HTMLElement>('[data-testid="grid.columnMenu.pin"]');
    expect(pin?.textContent?.trim()).toBe('Pin column');
    pin!.click();
    await nextTick();
    expect(wrapper.emitted('column-pin')).toEqual([[{ pinned: ['c2'] }]]);
    expect(inPane('c2')).toBe('pinned');
    expect(cols[2]!.pinned).toBe(false);
    // Pinned columns come first, in the order the owner gave them.
    const order = wrapper
      .findAll('[data-testid="grid.header.cell"]')
      .map((cell) => cell.attributes('data-column'));
    expect(order[0]).toBe('c2');

    await header(wrapper, 'c2').get('[data-testid="grid.header.menu"]').trigger('click');
    await nextTick();
    const unpin = document.body.querySelector<HTMLElement>('[data-testid="grid.columnMenu.pin"]');
    expect(unpin?.textContent?.trim()).toBe('Unpin column');
    unpin!.click();
    await nextTick();
    expect(wrapper.emitted('column-pin')?.[1]).toEqual([{ pinned: [] }]);
    expect(inPane('c2')).toBe('scroll');
  });

  it("starts from the owner's pinned columns and keeps them when pinning another", async () => {
    const cols = makeColumns(4, 1);
    const { source, load } = makeSource(10, cols);
    load(0, 10);
    const wrapper = await render(source, {
      pinnable: true,
      labels: { pinColumn: 'Anheften', unpinColumn: 'Lösen' },
    });
    await header(wrapper, 'c0').get('[data-testid="grid.header.menu"]').trigger('click');
    await nextTick();
    const unpin = document.body.querySelector<HTMLElement>('[data-testid="grid.columnMenu.pin"]');
    expect(unpin?.textContent?.trim()).toBe('Lösen');
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    await header(wrapper, 'c3').get('[data-testid="grid.header.menu"]').trigger('click');
    await nextTick();
    const pins = document.body.querySelectorAll<HTMLElement>('[data-testid="grid.columnMenu.pin"]');
    const pin = pins[pins.length - 1]!;
    expect(pin.textContent?.trim()).toBe('Anheften');
    pin.click();
    await nextTick();
    expect(wrapper.emitted('column-pin')).toEqual([[{ pinned: ['c0', 'c3'] }]]);
  });

  it('offers no pin item unless the owner opts in with pinnable (it must persist column-pin)', async () => {
    const { wrapper } = await grid();
    await header(wrapper, 'c2').get('[data-testid="grid.header.menu"]').trigger('click');
    await nextTick();
    expect(document.body.querySelector('[data-testid="grid.columnMenu.hide"]')).not.toBeNull();
    expect(document.body.querySelector('[data-testid="grid.columnMenu.pin"]')).toBeNull();
  });

  it('takes its own text from the labels prop', async () => {
    const { wrapper } = await grid({ labels: { filter: 'Filtern' } });
    expect(header(wrapper, 'c0').get('[data-testid="grid.header.filter"]').attributes('aria-label')).toBe(
      'Filtern',
    );
  });
});
