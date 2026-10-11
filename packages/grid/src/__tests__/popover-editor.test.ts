import type { CellValue } from '@suite/contracts';
import { mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import PopoverEditor from '../editing/PopoverEditor.vue';
import { DEFAULT_LABELS } from '../labels';
import type { GridColumn } from '../types';
import { makeSource, render, useGridHarness } from './helpers';

// WP 1.9 item 6: JSON and long text open a popover editor (CommonTextarea) instead of the one-line input. JSON is
// validated before the commit, with the error inline; the raw text is kept, never re-serialized.

useGridHarness();

const settle = async () => {
  for (let i = 0; i < 4; i++) await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const JSON_COLUMN: GridColumn = { key: 'doc', name: 'doc', typeName: 'jsonb', kind: 'json', nullable: true };
const TEXT_COLUMN: GridColumn = {
  key: 'notes',
  name: 'notes',
  typeName: 'text',
  kind: 'text',
  nullable: true,
};

const wrappers: { unmount(): void }[] = [];
afterEach(() => {
  while (wrappers.length) wrappers.pop()?.unmount();
});

async function open(column: GridColumn, value: CellValue): Promise<VueWrapper> {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  const wrapper = mount(PopoverEditor, {
    props: { column, value, labels: DEFAULT_LABELS },
    attachTo: document.body,
  });
  wrappers.push(wrapper);
  await settle();
  return wrapper;
}

const textarea = () =>
  document.body.querySelector<HTMLTextAreaElement>('[data-testid="grid.editor.textarea"]');
const byTestId = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function type(text: string) {
  const el = textarea()!;
  el.value = text;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
}

async function press(key: string, init: KeyboardEventInit = {}) {
  textarea()!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  await settle();
}

describe('PopoverEditor', () => {
  it('opens a focused textarea with the raw JSON text', async () => {
    await open(JSON_COLUMN, { $t: 'json', v: '{"n": 12345678901234567890}' });
    expect(textarea()).not.toBeNull();
    expect(textarea()!.value).toBe('{"n": 12345678901234567890}');
    expect(document.activeElement).toBe(textarea());
  });

  it('validates JSON before the commit, with the error inline', async () => {
    const wrapper = await open(JSON_COLUMN, { $t: 'json', v: '{}' });
    await type('{"a": ');
    expect(byTestId('grid.editor.error')?.textContent).toBe(DEFAULT_LABELS.invalidJson);
    expect(textarea()!.getAttribute('aria-invalid')).toBe('true');
    expect(byTestId('grid.editor.save')!.hasAttribute('disabled')).toBe(true);
    await press('Enter', { ctrlKey: true });
    expect(wrapper.emitted('commit')).toBeUndefined();
    await type('{"a": 1.10}');
    expect(byTestId('grid.editor.error')).toBeNull();
    await press('Enter', { ctrlKey: true });
    expect(wrapper.emitted('commit')).toEqual([[{ $t: 'json', v: '{"a": 1.10}' }, 'none']]);
  });

  it('Enter alone adds a line; Save commits long text', async () => {
    const wrapper = await open(TEXT_COLUMN, 'line one');
    await press('Enter');
    expect(wrapper.emitted('commit')).toBeUndefined();
    await type('line one\nline two');
    byTestId('grid.editor.save')!.click();
    await settle();
    expect(wrapper.emitted('commit')).toEqual([['line one\nline two', 'none']]);
  });

  it('Escape and Cancel discard the change', async () => {
    const wrapper = await open(TEXT_COLUMN, 'a');
    await type('b');
    await press('Escape');
    expect(wrapper.emitted('cancel')).toHaveLength(1);
    expect(wrapper.emitted('commit')).toBeUndefined();
    wrapper.unmount();
    await settle();

    const other = await open(TEXT_COLUMN, 'a');
    byTestId('grid.editor.cancel')!.click();
    await settle();
    expect(other.emitted('cancel')).toHaveLength(1);
  });
});

describe('PopoverEditor outside clicks', () => {
  const outside = async () => {
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    await settle();
  };

  it('an outside click keeps invalid JSON open, with its error', async () => {
    const wrapper = await open(JSON_COLUMN, { $t: 'json', v: '{}' });
    await type('{"a": ');
    await outside();
    expect(wrapper.emitted('commit')).toBeUndefined();
    expect(wrapper.emitted('cancel')).toBeUndefined();
    expect(textarea()).not.toBeNull();
  });

  it('an outside click commits a valid value without taking focus back', async () => {
    const wrapper = await open(JSON_COLUMN, { $t: 'json', v: '{}' });
    await type('[1]');
    await outside();
    expect(wrapper.emitted('commit')).toEqual([[{ $t: 'json', v: '[1]' }, 'blur']]);
  });

  it("Enter while an IME is composing is the IME's", async () => {
    const wrapper = await open(TEXT_COLUMN, 'a');
    await press('Enter', { ctrlKey: true, isComposing: true });
    await press('Escape', { isComposing: true });
    expect(wrapper.emitted('commit')).toBeUndefined();
    expect(wrapper.emitted('cancel')).toBeUndefined();
  });
});

describe('<DataGrid> popover editing', () => {
  const columns: GridColumn[] = [
    { key: 'id', name: 'id', typeName: 'int4', kind: 'number', nullable: false, width: 100 },
    { ...JSON_COLUMN, width: 100 },
    { ...TEXT_COLUMN, width: 100 },
  ];
  const cells = (column: GridColumn, row: number): CellValue =>
    column.kind === 'json'
      ? { $t: 'json', v: `{"row": ${row}}` }
      : column.kind === 'number'
        ? row
        : 'x'.repeat(300);

  async function editFromMenu(wrapper: VueWrapper, row: number, column: string) {
    const cell = wrapper.get(`[data-row="${row}"] [role="gridcell"][data-column="${column}"]`);
    await cell.trigger('pointerdown', { button: 2 });
    await cell.trigger('contextmenu', { button: 2, clientX: 10, clientY: 10 });
    await settle();
    document.body.querySelector<HTMLElement>('[data-id="grid.editCell"]')!.click();
    await settle();
  }

  it('a JSON cell opens the popover editor and its commit emits edit', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const { source, load } = makeSource(100, columns, cells);
    load(0, 50);
    const wrapper = await render(source);
    await editFromMenu(wrapper, 2, 'doc');
    expect(textarea()?.value).toBe('{"row": 2}');
    await type('{"row": 20}');
    await press('Enter', { ctrlKey: true });
    expect(wrapper.emitted('edit')).toEqual([
      [{ row: 2, column: 'doc', value: { $t: 'json', v: '{"row": 20}' } }],
    ]);
    expect(textarea()).toBeNull();
  });

  it('a long text cell opens the popover editor', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const { source, load } = makeSource(100, columns, cells);
    load(0, 50);
    const wrapper = await render(source);
    await editFromMenu(wrapper, 1, 'notes');
    expect(textarea()?.value).toBe('x'.repeat(300));
  });
});
