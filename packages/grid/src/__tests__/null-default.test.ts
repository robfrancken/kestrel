import type { VueWrapper } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import type { GridColumn } from '../types';
import { makeSource, render, useGridHarness } from './helpers';

// WP 1.9 item 6: "Set NULL" emits set-null for every selected editable cell, "Set DEFAULT" emits edit with
// { $default: true }. Both are in the context menu and disabled where the grid can't edit.

useGridHarness();

const settle = async () => {
  for (let i = 0; i < 4; i++) await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const COLUMNS: GridColumn[] = [
  { key: 'a', name: 'a', typeName: 'text', kind: 'text', nullable: true, width: 100 },
  { key: 'b', name: 'b', typeName: 'text', kind: 'text', nullable: false, width: 100 },
  { key: 'c', name: 'c', typeName: 'text', kind: 'text', nullable: true, editable: false, width: 100 },
  { key: 'd', name: 'd', typeName: 'int4', kind: 'number', nullable: null, width: 100 },
];

async function setup(props: Record<string, unknown> = {}) {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  const { source, load } = makeSource(100, COLUMNS);
  load(0, 50);
  const wrapper = await render(source, props);
  return wrapper;
}

const cell = (wrapper: VueWrapper, row: number, column: string) =>
  wrapper.get(`[data-row="${row}"] [role="gridcell"][data-column="${column}"]`);

/** Selects rows 1–2 across every column, then opens the menu on a cell inside the selection. */
async function selectAndOpenMenu(wrapper: VueWrapper) {
  await cell(wrapper, 1, 'a').trigger('pointerdown', { button: 0 });
  window.dispatchEvent(new PointerEvent('pointerup'));
  await cell(wrapper, 2, 'd').trigger('pointerdown', { button: 0, shiftKey: true });
  window.dispatchEvent(new PointerEvent('pointerup'));
  const target = cell(wrapper, 2, 'b');
  await target.trigger('pointerdown', { button: 2 });
  await target.trigger('contextmenu', { button: 2, clientX: 10, clientY: 10 });
  await settle();
}

const item = (id: string) =>
  document.body.querySelector<HTMLElement>(`[data-testid="grid.menu.item"][data-id="${id}"]`);

describe('Set NULL and Set DEFAULT', () => {
  it('Set NULL emits set-null for every selected editable, nullable cell', async () => {
    const wrapper = await setup();
    await selectAndOpenMenu(wrapper);
    item('grid.setNull')!.click();
    await settle();
    expect(wrapper.emitted('set-null')).toEqual([
      [
        {
          cells: [
            { row: 1, column: 'a' },
            { row: 1, column: 'd' },
            { row: 2, column: 'a' },
            { row: 2, column: 'd' },
          ],
        },
      ],
    ]);
  });

  it('Set DEFAULT emits one edit with { $default: true } per selected editable cell', async () => {
    const wrapper = await setup();
    await selectAndOpenMenu(wrapper);
    item('grid.setDefault')!.click();
    await settle();
    expect(wrapper.emitted('edit')).toEqual(
      [1, 2].flatMap((row) => ['a', 'b', 'd'].map((column) => [{ row, column, value: { $default: true } }])),
    );
  });

  it('both are disabled when the grid is read-only', async () => {
    const wrapper = await setup({ readOnly: true });
    await selectAndOpenMenu(wrapper);
    expect(item('grid.setNull')!.hasAttribute('data-disabled')).toBe(true);
    expect(item('grid.setDefault')!.hasAttribute('data-disabled')).toBe(true);
    item('grid.setNull')!.click();
    item('grid.setDefault')!.click();
    await settle();
    expect(wrapper.emitted('set-null')).toBeUndefined();
    expect(wrapper.emitted('edit')).toBeUndefined();
  });

  it('both are disabled on a cell of a column that is not editable', async () => {
    const wrapper = await setup();
    const target = cell(wrapper, 3, 'c');
    await target.trigger('pointerdown', { button: 2 });
    await target.trigger('contextmenu', { button: 2, clientX: 10, clientY: 10 });
    await settle();
    expect(item('grid.setNull')!.hasAttribute('data-disabled')).toBe(true);
    expect(item('grid.setDefault')!.hasAttribute('data-disabled')).toBe(true);
    expect(item('grid.editCell')!.hasAttribute('data-disabled')).toBe(true);
  });

  it('Set NULL is disabled when no selected cell can be NULL', async () => {
    const wrapper = await setup();
    const target = cell(wrapper, 3, 'b');
    await target.trigger('pointerdown', { button: 2 });
    await target.trigger('contextmenu', { button: 2, clientX: 10, clientY: 10 });
    await settle();
    expect(item('grid.setNull')!.hasAttribute('data-disabled')).toBe(true);
    expect(item('grid.setDefault')!.hasAttribute('data-disabled')).toBe(false);
  });
});
