import type { CellValue } from '@suite/contracts';
import type { VueWrapper } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import type { GridColumn } from '../types';
import { gridMetrics } from '../metrics';
import { makeSource, render, scrollTo, useGridHarness, VIEWPORT } from './helpers';

// WP 1.9 items 5 and 6 (03 §7.2): Enter or F2 edits the active cell, a printable key starts an edit with that
// character, Escape cancels, Tab commits and moves, Delete/Backspace clears cells. readOnly and editable: false
// can't be bypassed, and focus returns to the grid after every edit.

useGridHarness();

const settle = async () => {
  for (let i = 0; i < 4; i++) await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const COLUMNS: GridColumn[] = [
  { key: 'name', name: 'name', typeName: 'text', kind: 'text', nullable: true, width: 100 },
  { key: 'qty', name: 'qty', typeName: 'int4', kind: 'number', nullable: false, width: 100 },
  { key: 'code', name: 'code', typeName: 'text', kind: 'text', nullable: false, width: 100 },
  {
    key: 'locked',
    name: 'locked',
    typeName: 'text',
    kind: 'text',
    nullable: true,
    editable: false,
    width: 100,
  },
  { key: 'extra', name: 'extra', typeName: 'text', kind: 'text', nullable: true, width: 100 },
];

const cellValue = (column: GridColumn, row: number): CellValue =>
  column.kind === 'number' ? row : `${column.key}${row}`;

async function setup(props: Record<string, unknown> = {}) {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  const { source, load } = makeSource(1_000, COLUMNS, cellValue);
  load(0, 1_000);
  const wrapper = await render(source, props);
  return wrapper;
}

const viewport = (wrapper: VueWrapper) => wrapper.get('[data-testid="grid.viewport"]').element as HTMLElement;
const cell = (wrapper: VueWrapper, row: number, column: string) =>
  wrapper.get(`[data-row="${row}"] [role="gridcell"][data-column="${column}"]`);
const editorInput = () => document.body.querySelector<HTMLInputElement>('[data-testid="grid.editor.input"]');

async function click(wrapper: VueWrapper, row: number, column: string) {
  await cell(wrapper, row, column).trigger('pointerdown', { button: 0 });
  window.dispatchEvent(new PointerEvent('pointerup'));
  viewport(wrapper).focus();
  await settle();
}

async function press(target: HTMLElement, key: string, init: KeyboardEventInit = {}) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  await settle();
}

async function type(text: string) {
  const input = editorInput()!;
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
}

const lastActive = (wrapper: VueWrapper) =>
  (wrapper.emitted('selection-change')?.at(-1)?.[0] as { active: unknown } | undefined)?.active;

describe('starting an edit', () => {
  it('Enter edits the active cell, from its value, focused', async () => {
    const wrapper = await setup();
    await click(wrapper, 2, 'name');
    await press(viewport(wrapper), 'Enter');
    expect(editorInput()?.value).toBe('name2');
    expect(document.activeElement).toBe(editorInput());
  });

  it('F2 edits the active cell', async () => {
    const wrapper = await setup();
    await click(wrapper, 3, 'qty');
    await press(viewport(wrapper), 'F2');
    expect(editorInput()?.value).toBe('3');
  });

  it('a printable key starts the edit with that character', async () => {
    const wrapper = await setup();
    await click(wrapper, 1, 'name');
    await press(viewport(wrapper), 'z');
    expect(editorInput()?.value).toBe('z');
  });

  it('nothing to edit without an active cell', async () => {
    const wrapper = await setup();
    viewport(wrapper).focus();
    await press(viewport(wrapper), 'Enter');
    expect(editorInput()).toBeNull();
  });
});

describe('finishing an edit', () => {
  it('Enter commits once, and focus and the active cell return to the grid', async () => {
    const wrapper = await setup();
    await click(wrapper, 2, 'name');
    await press(viewport(wrapper), 'Enter');
    await type('renamed');
    await press(editorInput()!, 'Enter');
    expect(wrapper.emitted('edit')).toEqual([[{ row: 2, column: 'name', value: 'renamed' }]]);
    expect(editorInput()).toBeNull();
    expect(document.activeElement).toBe(viewport(wrapper));
    expect(lastActive(wrapper)).toEqual({ row: 2, column: 'name' });
  });

  it('an unchanged value emits nothing', async () => {
    const wrapper = await setup();
    await click(wrapper, 2, 'name');
    await press(viewport(wrapper), 'Enter');
    await press(editorInput()!, 'Enter');
    expect(wrapper.emitted('edit')).toBeUndefined();
  });

  it('Escape cancels: no edit, focus back, the selection kept', async () => {
    const wrapper = await setup();
    await click(wrapper, 2, 'name');
    await press(viewport(wrapper), 'Enter');
    await type('discarded');
    await press(editorInput()!, 'Escape');
    expect(wrapper.emitted('edit')).toBeUndefined();
    expect(editorInput()).toBeNull();
    expect(document.activeElement).toBe(viewport(wrapper));
    expect(lastActive(wrapper)).toEqual({ row: 2, column: 'name' });
  });

  it('Tab commits and moves to the next cell; Shift+Tab to the previous', async () => {
    const wrapper = await setup();
    await click(wrapper, 4, 'name');
    await press(viewport(wrapper), 'Enter');
    await type('a');
    await press(editorInput()!, 'Tab');
    expect(wrapper.emitted('edit')).toEqual([[{ row: 4, column: 'name', value: 'a' }]]);
    expect(lastActive(wrapper)).toEqual({ row: 4, column: 'qty' });
    await press(viewport(wrapper), 'Enter');
    await type('7');
    await press(editorInput()!, 'Tab', { shiftKey: true });
    expect(wrapper.emitted('edit')?.[1]).toEqual([{ row: 4, column: 'qty', value: 7 }]);
    expect(lastActive(wrapper)).toEqual({ row: 4, column: 'name' });
  });

  it('an edit survives its row scrolling out of the window and back', async () => {
    const wrapper = await setup();
    await click(wrapper, 1, 'name');
    await press(viewport(wrapper), 'Enter');
    await type('kept');
    await scrollTo(wrapper, gridMetrics(12, 'compact').rowHeight * 600);
    expect(wrapper.find('[data-row="1"]').exists()).toBe(false);
    expect(editorInput()?.value).toBe('kept');
    await scrollTo(wrapper, 0);
    await press(editorInput()!, 'Enter');
    expect(wrapper.emitted('edit')).toEqual([[{ row: 1, column: 'name', value: 'kept' }]]);
  });
});

describe('review fixes', () => {
  it('opening a NULL cell and pressing Enter stages nothing', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const { source, load } = makeSource(100, COLUMNS, (column, row) =>
      row === 2 ? null : cellValue(column, row),
    );
    load(0, 100);
    const wrapper = await render(source);
    await click(wrapper, 2, 'name');
    await press(viewport(wrapper), 'F2');
    await press(editorInput()!, 'Enter');
    expect(wrapper.emitted('edit')).toBeUndefined();
  });

  it('a blur to a control outside the grid commits and leaves focus there', async () => {
    const wrapper = await setup();
    const outside = document.createElement('input');
    document.body.append(outside);
    await click(wrapper, 2, 'name');
    await press(viewport(wrapper), 'Enter');
    await type('moved');
    // Chromium cancels a focus move when a blur handler moves focus elsewhere: the grid must not refocus itself.
    const refocus = vi.spyOn(viewport(wrapper), 'focus');
    outside.focus();
    await settle();
    expect(wrapper.emitted('edit')).toEqual([[{ row: 2, column: 'name', value: 'moved' }]]);
    expect(refocus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('readOnly: whole rows selected and Delete emits no delete-rows', async () => {
    const wrapper = await setup({ readOnly: true, rowNumbers: true });
    await wrapper
      .get('[data-pane="pinned"] [data-row="3"] [data-gutter]')
      .trigger('pointerdown', { button: 0 });
    viewport(wrapper).focus();
    await press(viewport(wrapper), 'Delete');
    expect(wrapper.emitted('delete-rows')).toBeUndefined();
  });

  it('the editor closes, emitting nothing, when the columns or the rows under it change', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const { source, load } = makeSource(1_000, COLUMNS, cellValue);
    load(0, 1_000);
    const wrapper = await render(source);
    await click(wrapper, 2, 'qty');
    await press(viewport(wrapper), 'Enter');
    expect(editorInput()).not.toBeNull();
    (source.columns as { value: GridColumn[] }).value = [...COLUMNS].reverse();
    await settle();
    expect(editorInput()).toBeNull();

    await click(wrapper, 2, 'qty');
    await press(viewport(wrapper), 'Enter');
    expect(editorInput()).not.toBeNull();
    (source.rowCount as { value: number }).value = 1;
    await settle();
    expect(editorInput()).toBeNull();
    expect(wrapper.emitted('edit')).toBeUndefined();
  });
});

describe('Delete and Backspace on cells', () => {
  it('set NULL in nullable columns and clear non-nullable text; other cells are left alone', async () => {
    const wrapper = await setup();
    await click(wrapper, 1, 'name');
    await cell(wrapper, 2, 'locked').trigger('pointerdown', { button: 0, shiftKey: true });
    window.dispatchEvent(new PointerEvent('pointerup'));
    viewport(wrapper).focus();
    await press(viewport(wrapper), 'Delete');
    expect(wrapper.emitted('set-null')).toEqual([
      [
        {
          cells: [
            { row: 1, column: 'name' },
            { row: 2, column: 'name' },
          ],
        },
      ],
    ]);
    expect(wrapper.emitted('edit')).toEqual([
      [{ row: 1, column: 'code', value: '' }],
      [{ row: 2, column: 'code', value: '' }],
    ]);
    expect(wrapper.emitted('delete-rows')).toBeUndefined();
  });

  it('Backspace does the same', async () => {
    const wrapper = await setup();
    await click(wrapper, 5, 'name');
    await press(viewport(wrapper), 'Backspace');
    expect(wrapper.emitted('set-null')).toEqual([[{ cells: [{ row: 5, column: 'name' }] }]]);
  });

  it('whole selected rows still emit delete-rows', async () => {
    const wrapper = await setup({ rowNumbers: true });
    await wrapper
      .get('[data-pane="pinned"] [data-row="3"] [data-gutter]')
      .trigger('pointerdown', { button: 0 });
    viewport(wrapper).focus();
    await press(viewport(wrapper), 'Delete');
    expect(wrapper.emitted('delete-rows')).toEqual([[{ rows: [3] }]]);
    expect(wrapper.emitted('set-null')).toBeUndefined();
  });
});

describe('read-only', () => {
  for (const [name, props, column] of [
    ['readOnly', { readOnly: true }, 'name'],
    ['editable: false', {}, 'locked'],
  ] as const) {
    it(`${name}: no edit starts by Enter, F2, typing or the menu, and nothing is cleared or pasted`, async () => {
      const readText = vi.fn(() => Promise.resolve('pasted'));
      vi.stubGlobal('navigator', { ...navigator, platform: 'Win32', clipboard: { readText } });
      const wrapper = await setup(props);
      await click(wrapper, 2, column);
      for (const key of ['Enter', 'F2', 'q']) {
        await press(viewport(wrapper), key);
        expect(editorInput(), key).toBeNull();
      }
      await press(viewport(wrapper), 'Delete');
      await press(viewport(wrapper), 'v', { ctrlKey: true });
      const target = cell(wrapper, 2, column);
      await target.trigger('pointerdown', { button: 2 });
      await target.trigger('contextmenu', { button: 2, clientX: 10, clientY: 10 });
      await settle();
      // A read-only grid shows no editing items; a locked column in an editable grid shows them disabled.
      const editItem = document.body.querySelector<HTMLElement>('[data-id="grid.editCell"]');
      if ('readOnly' in props) expect(editItem).toBeNull();
      else expect(editItem?.hasAttribute('data-disabled')).toBe(true);
      editItem?.click();
      await settle();
      expect(editorInput()).toBeNull();
      expect(wrapper.emitted('edit')).toBeUndefined();
      expect(wrapper.emitted('set-null')).toBeUndefined();
      expect(wrapper.emitted('paste')).toBeUndefined();
    });
  }
});

describe('insert row', () => {
  async function menuOn(wrapper: VueWrapper, selector: string) {
    const target = wrapper.get(selector);
    await target.trigger('pointerdown', { button: 2 });
    await target.trigger('contextmenu', { button: 2, clientX: 10, clientY: 10 });
    await settle();
    return document.body.querySelector<HTMLElement>('[data-id="grid.insertRow"]');
  }

  it('the menu emits insert-row after the target row', async () => {
    const wrapper = await setup({ rowNumbers: true });
    (await menuOn(wrapper, '[data-row="4"] [role="gridcell"][data-column="qty"]'))!.click();
    await settle();
    (await menuOn(wrapper, '[data-pane="pinned"] [data-row="6"] [data-gutter]'))!.click();
    await settle();
    expect(wrapper.emitted('insert-row')).toEqual([[{ after: 4 }], [{ after: 6 }]]);
  });

  it('is not offered when read-only', async () => {
    const wrapper = await setup({ readOnly: true, rowNumbers: true });
    expect(await menuOn(wrapper, '[data-row="4"] [role="gridcell"][data-column="qty"]')).toBeNull();
    expect(await menuOn(wrapper, '[data-pane="pinned"] [data-row="6"] [data-gutter]')).toBeNull();
  });
});

// The happy-dom viewport is fixed; keep the import used for the scroll arithmetic above.
void VIEWPORT;
