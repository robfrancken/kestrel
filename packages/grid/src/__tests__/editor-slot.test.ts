import type { CellValue } from '@suite/contracts';
import { mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, shallowRef } from 'vue';

import DataGrid from '../DataGrid.vue';
import type { EditorSlotProps } from '../editing/editor';
import { DEFAULT_LABELS } from '../labels';
import type { GridColumn, GridEditState, GridMenuItem } from '../types';
import { makeSource, useGridHarness } from './helpers';

// Database 1.x §3.3 (WP 10.1): an `editor-<column key>` slot replaces the built-in editor for its column, the
// editing twin of `cell-<column key>`. The grid keeps when an editor may open, focus, Tab movement and closing
// when the source changes; `commit` emits `edit` once, `finish` emits nothing, and only the first of them counts.

useGridHarness();

const settle = async () => {
  for (let i = 0; i < 4; i++) await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const COLUMNS: GridColumn[] = [
  { key: 'name', name: 'name', typeName: 'text', kind: 'text', nullable: true, width: 100 },
  { key: 'customer_id', name: 'customer_id', typeName: 'int4', kind: 'number', nullable: true, width: 100 },
  {
    key: 'locked',
    name: 'locked',
    typeName: 'int4',
    kind: 'number',
    nullable: true,
    editable: false,
    width: 100,
  },
];

const cellValue = (column: GridColumn, row: number): CellValue =>
  column.kind === 'number' ? row : `${column.key}${row}`;

let slotProps: EditorSlotProps | null = null;
const wrappers: VueWrapper[] = [];
afterEach(() => {
  slotProps = null;
  while (wrappers.length) wrappers.pop()?.unmount();
});

/** The test's slot content: an input that records the props it got. */
const slot = (props: EditorSlotProps) => {
  slotProps = props;
  return h('input', { 'data-testid': 'test.editorSlot', value: props.initialText ?? '' });
};

async function setup(props: Record<string, unknown> = {}, slots: Record<string, unknown> = {}) {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  const made = makeSource(100, COLUMNS, cellValue);
  made.load(0, 100);
  const wrapper = mount(DataGrid, {
    props: { source: made.source, ...props },
    slots: { 'editor-customer_id': slot, 'editor-locked': slot, ...slots },
    attachTo: document.body,
  });
  wrappers.push(wrapper);
  await settle();
  return { wrapper, source: made.source };
}

const viewport = (wrapper: VueWrapper) => wrapper.get('[data-testid="grid.viewport"]').element as HTMLElement;
const cell = (wrapper: VueWrapper, row: number, column: string) =>
  wrapper.get(`[data-row="${row}"] [role="gridcell"][data-column="${column}"]`);
const slotInput = () => document.body.querySelector<HTMLInputElement>('[data-testid="test.editorSlot"]');
const builtinInput = () => document.body.querySelector<HTMLInputElement>('[data-testid="grid.editor.input"]');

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

async function edit(wrapper: VueWrapper, row: number, column: string, key = 'Enter') {
  await click(wrapper, row, column);
  await press(viewport(wrapper), key);
}

const lastActive = (wrapper: VueWrapper) =>
  (wrapper.emitted('selection-change')?.at(-1)?.[0] as { active: unknown } | undefined)?.active;

describe('the editor slot', () => {
  it('replaces the built-in editor only for its column', async () => {
    const { wrapper } = await setup();
    await edit(wrapper, 2, 'customer_id');
    expect(slotInput()).not.toBeNull();
    expect(builtinInput()).toBeNull();
    expect(slotInput()!.closest('[data-testid="grid.editor"]')).not.toBeNull();
    expect(slotProps).toMatchObject({ row: 2, value: 2, initialText: undefined, labels: DEFAULT_LABELS });
    expect(slotProps?.column.key).toBe('customer_id');
    await press(slotInput()!, 'x');
    slotProps!.finish('none');
    await settle();

    await edit(wrapper, 2, 'name');
    expect(slotInput()).toBeNull();
    expect(builtinInput()?.value).toBe('name2');
  });

  it('opens on Enter, F2 and the menu without initial text, and on a typed key with it', async () => {
    const { wrapper } = await setup();
    for (const key of ['Enter', 'F2']) {
      await edit(wrapper, 3, 'customer_id', key);
      expect(slotInput(), key).not.toBeNull();
      expect(slotProps?.initialText, key).toBeUndefined();
      slotProps!.finish('none');
      await settle();
      expect(slotInput(), key).toBeNull();
    }
    await edit(wrapper, 3, 'customer_id', '7');
    expect(slotProps?.initialText).toBe('7');
    expect(slotInput()?.value).toBe('7');
    slotProps!.finish('none');
    await settle();

    const target = cell(wrapper, 4, 'customer_id');
    await target.trigger('pointerdown', { button: 2 });
    await target.trigger('contextmenu', { button: 2, clientX: 10, clientY: 10 });
    await settle();
    document.body.querySelector<HTMLElement>('[data-id="grid.editCell"]')!.click();
    await settle();
    expect(slotInput()).not.toBeNull();
    expect(slotProps).toMatchObject({ row: 4, initialText: undefined });
  });

  it('commit emits edit once, focus returns to the grid, and an unchanged value emits nothing', async () => {
    const { wrapper } = await setup();
    await edit(wrapper, 2, 'customer_id');
    slotProps!.commit(42, 'none');
    await settle();
    expect(wrapper.emitted('edit')).toEqual([[{ row: 2, column: 'customer_id', value: 42 }]]);
    expect(slotInput()).toBeNull();
    expect(document.activeElement).toBe(viewport(wrapper));

    await edit(wrapper, 5, 'customer_id');
    slotProps!.commit(5, 'none');
    await settle();
    expect(wrapper.emitted('edit')).toHaveLength(1);
  });

  it('finish emits nothing and moves like Tab', async () => {
    const { wrapper } = await setup();
    await edit(wrapper, 2, 'customer_id');
    slotProps!.finish('next');
    await settle();
    expect(wrapper.emitted('edit')).toBeUndefined();
    expect(slotInput()).toBeNull();
    expect(lastActive(wrapper)).toEqual({ row: 2, column: 'locked' });
    expect(document.activeElement).toBe(viewport(wrapper));

    await edit(wrapper, 2, 'customer_id');
    slotProps!.finish('previous');
    await settle();
    expect(lastActive(wrapper)).toEqual({ row: 2, column: 'name' });
  });

  it('a blur finish leaves focus where it went', async () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    const { wrapper } = await setup();
    await edit(wrapper, 2, 'customer_id');
    outside.focus();
    slotProps!.commit(9, 'blur');
    await settle();
    expect(wrapper.emitted('edit')).toEqual([[{ row: 2, column: 'customer_id', value: 9 }]]);
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('only the first commit or finish of an edit counts', async () => {
    const { wrapper } = await setup();
    await edit(wrapper, 2, 'customer_id');
    const first = slotProps!;
    first.finish('none');
    first.commit(1, 'next');
    first.finish('next');
    await settle();
    expect(wrapper.emitted('edit')).toBeUndefined();
    expect(lastActive(wrapper)).toEqual({ row: 2, column: 'customer_id' });

    // A stale slot's commit doesn't reach the next edit.
    await edit(wrapper, 3, 'customer_id');
    first.commit(1, 'none');
    await settle();
    expect(wrapper.emitted('edit')).toBeUndefined();
    expect(slotInput()).not.toBeNull();
    slotProps!.commit(30, 'none');
    slotProps!.commit(31, 'none');
    await settle();
    expect(wrapper.emitted('edit')).toEqual([[{ row: 3, column: 'customer_id', value: 30 }]]);
  });

  it('never opens in a read-only grid, on an editable: false column or on a deleted row', async () => {
    const readOnly = await setup({ readOnly: true });
    for (const key of ['Enter', 'F2', '7']) {
      await edit(readOnly.wrapper, 2, 'customer_id', key);
      expect(slotInput(), key).toBeNull();
    }
    readOnly.wrapper.unmount();

    const locked = await setup();
    await edit(locked.wrapper, 2, 'locked');
    expect(slotInput()).toBeNull();
    locked.wrapper.unmount();

    const editState: GridEditState = {
      dirty: new Map(),
      inserted: [],
      deleted: new Set([2]),
      valueAt: () => undefined,
    };
    const deleted = await setup({ editState });
    await edit(deleted.wrapper, 2, 'customer_id');
    expect(slotInput()).toBeNull();
    await edit(deleted.wrapper, 3, 'customer_id');
    expect(slotInput()).not.toBeNull();
  });

  it('a new source closes it without emitting', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const first = makeSource(100, COLUMNS, cellValue);
    first.load(0, 100);
    const next = makeSource(100, COLUMNS, cellValue);
    next.load(0, 100);
    const source = shallowRef(first.source);
    const edits: unknown[] = [];
    const Host = defineComponent(
      () => () =>
        h(
          DataGrid,
          { source: source.value, onEdit: (event: unknown) => edits.push(event) },
          { 'editor-customer_id': slot },
        ),
    );
    const host = mount(Host, { attachTo: document.body });
    wrappers.push(host);
    await settle();
    const wrapper = host.findComponent(DataGrid);
    await edit(wrapper, 2, 'customer_id');
    expect(slotInput()).not.toBeNull();
    const stale = slotProps!;
    source.value = next.source;
    await settle();
    expect(slotInput()).toBeNull();
    stale.commit(1, 'none');
    await settle();
    expect(edits).toEqual([]);
  });

  it('validate follows the built-in editor rules and the grid labels', async () => {
    const { wrapper } = await setup();
    await edit(wrapper, 2, 'customer_id');
    expect(slotProps!.validate('x')).toEqual({ ok: false, message: DEFAULT_LABELS.invalidNumber });
    expect(slotProps!.validate('12')).toEqual({ ok: true, value: 12 });
    expect(slotProps!.validate('')).toEqual({ ok: true, value: null });
  });
});

describe('menu item titles', () => {
  it('renders an item title as its tooltip', async () => {
    const run = vi.fn();
    const contextMenu = (): GridMenuItem[] => [
      { type: 'item', id: 'ref', label: 'orders · customer_id', title: 'orders_customer_id_fkey', run },
    ];
    const { wrapper } = await setup({ contextMenu });
    const target = cell(wrapper, 1, 'name');
    await target.trigger('pointerdown', { button: 2 });
    await target.trigger('contextmenu', { button: 2, clientX: 10, clientY: 10 });
    await settle();
    const item = document.body.querySelector<HTMLElement>('[data-testid="grid.menu.item"][data-id="ref"]');
    expect(item?.getAttribute('title')).toBe('orders_customer_id_fkey');
  });
});
