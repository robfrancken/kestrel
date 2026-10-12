import type { VueWrapper } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import { DEFAULT_LABELS, type GridLabels } from '../labels';
import type { GridMenuItem, GridTarget } from '../types';
import { makeColumns, makeSource, render, useGridHarness } from './helpers';

// WP 1.9 item 9 (and item 7's menu copy items): right-click opens CommonContextMenu with the owner's items for
// the target plus the grid's built-in copy items.

useGridHarness();

const settle = async () => {
  for (let i = 0; i < 4; i++) await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

async function setup(contextMenu?: (target: GridTarget) => GridMenuItem[]) {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  const columns = makeColumns(4, 1);
  const { source, load } = makeSource(1_000, columns);
  load(0, 100);
  const wrapper = await render(source, { rowNumbers: true, ...(contextMenu ? { contextMenu } : {}) });
  return { wrapper };
}

const cell = (wrapper: VueWrapper, row: number, column: string) =>
  wrapper.get(`[data-row="${row}"] [role="gridcell"][data-column="${column}"]`);

const menu = () => document.body.querySelector<HTMLElement>('[data-testid="grid.menu"]');
const menuItems = () =>
  [...document.body.querySelectorAll<HTMLElement>('[data-testid="grid.menu.item"]')].map(
    (el) => el.dataset['id'],
  );

async function rightClick(wrapper: VueWrapper, selector: string) {
  const target = wrapper.get(selector);
  await target.trigger('pointerdown', { button: 2 });
  await target.trigger('contextmenu', { button: 2, clientX: 10, clientY: 10 });
  await settle();
}

describe('<DataGrid> context menu', () => {
  it('asks contextMenu for the cell, gutter, header or empty target', async () => {
    const contextMenu = vi.fn<(target: GridTarget) => GridMenuItem[]>(() => []);
    const { wrapper } = await setup(contextMenu);
    await rightClick(wrapper, '[data-row="3"] [role="gridcell"][data-column="c2"]');
    expect(contextMenu).toHaveBeenLastCalledWith({ kind: 'cell', row: 3, column: 'c2' });
    await rightClick(wrapper, '[data-pane="pinned"] [data-row="5"] [data-gutter]');
    expect(contextMenu).toHaveBeenLastCalledWith({ kind: 'gutter', row: 5 });
    await rightClick(wrapper, '[role="columnheader"][data-column="c1"]');
    expect(contextMenu).toHaveBeenLastCalledWith({ kind: 'header', column: 'c1' });
    await rightClick(wrapper, '[data-testid="grid.viewport"]');
    expect(contextMenu).toHaveBeenCalledTimes(4);
  });

  it('a right-click on empty space asks for the empty target', async () => {
    const contextMenu = vi.fn<(target: GridTarget) => GridMenuItem[]>(() => []);
    const { wrapper } = await setup(contextMenu);
    await wrapper.get('.grid-canvas').trigger('contextmenu');
    await settle();
    expect(contextMenu).toHaveBeenLastCalledWith({ kind: 'empty' });
  });

  it('renders the owner items, separators, submenus, disabled and destructive items, then the built-in editing and copy items', async () => {
    const run = vi.fn();
    const { wrapper } = await setup(() => [
      { type: 'item', id: 'edit', label: 'Edit row', shortcut: 'Enter', run },
      { type: 'separator' },
      { type: 'item', id: 'locked', label: 'Locked', disabled: true, run },
      { type: 'item', id: 'drop', label: 'Delete row', destructive: true, run },
      { type: 'submenu', label: 'More', items: [{ type: 'item', id: 'nested', label: 'Nested', run }] },
    ]);
    await rightClick(wrapper, '[data-row="2"] [role="gridcell"][data-column="c1"]');
    expect(menu()).not.toBeNull();
    expect(menuItems()).toEqual([
      'edit',
      'locked',
      'drop',
      'grid.editCell',
      'grid.setNull',
      'grid.setDefault',
      'grid.insertRow',
      'grid.copy',
      'grid.copyWithHeaders',
    ]);
    const byId = (id: string) =>
      document.body.querySelector<HTMLElement>(`[data-testid="grid.menu.item"][data-id="${id}"]`)!;
    expect(byId('locked').hasAttribute('data-disabled')).toBe(true);
    expect(byId('drop').dataset['variant']).toBe('destructive');
    expect(byId('edit').textContent).toContain('Enter');
    expect(document.body.querySelectorAll('[data-testid="grid.menu.separator"]').length).toBe(3);
    expect(document.body.querySelectorAll('[data-testid="grid.menu.submenu"]').length).toBe(2);
    byId('edit').click();
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('the built-in copy items emit copy in TSV with and without headers', async () => {
    const { wrapper } = await setup();
    await rightClick(wrapper, '[data-row="2"] [role="gridcell"][data-column="c1"]');
    document.body.querySelector<HTMLElement>('[data-id="grid.copyWithHeaders"]')!.click();
    await settle();
    expect(wrapper.emitted('copy')).toEqual([
      [{ ranges: [{ rowStart: 2, rowEnd: 3, colStart: 1, colEnd: 2 }], format: 'tsv', includeHeaders: true }],
    ]);
  });

  it('"Copy as" emits the other formats', async () => {
    const { wrapper } = await setup();
    await rightClick(wrapper, '[data-row="2"] [role="gridcell"][data-column="c1"]');
    const trigger = document.body.querySelector<HTMLElement>('[data-testid="grid.menu.submenu"]')!;
    trigger.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }));
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    trigger.click();
    await settle();
    for (const format of ['csv', 'json', 'markdown', 'sqlInsert']) {
      expect(document.body.querySelector(`[data-id="grid.copyAs.${format}"]`)).not.toBeNull();
    }
    document.body.querySelector<HTMLElement>('[data-id="grid.copyAs.markdown"]')!.click();
    await settle();
    expect(wrapper.emitted('copy')?.[0]?.[0]).toMatchObject({ format: 'markdown', includeHeaders: true });
  });

  it('"Copy as" offers CSV without and with headers (DATA-9)', async () => {
    const { wrapper } = await setup();
    const openCopyAs = async () => {
      await rightClick(wrapper, '[data-row="2"] [role="gridcell"][data-column="c1"]');
      const trigger = document.body.querySelector<HTMLElement>('[data-testid="grid.menu.submenu"]')!;
      trigger.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }));
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      trigger.click();
      await settle();
    };
    await openCopyAs();
    const plain = document.body.querySelector<HTMLElement>('[data-id="grid.copyAs.csv"]')!;
    const headed = document.body.querySelector<HTMLElement>('[data-id="grid.copyAs.csvWithHeaders"]')!;
    expect(plain.textContent).toContain('CSV');
    expect(headed.textContent).toContain('CSV with headers');
    plain.click();
    await settle();
    expect(wrapper.emitted('copy')?.[0]?.[0]).toMatchObject({ format: 'csv', includeHeaders: false });
    await openCopyAs();
    document.body.querySelector<HTMLElement>('[data-id="grid.copyAs.csvWithHeaders"]')!.click();
    await settle();
    expect(wrapper.emitted('copy')?.[1]?.[0]).toMatchObject({ format: 'csv', includeHeaders: true });
  });

  it('a read-only grid shows no editing items, not even disabled ones (gap 15)', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const { source, load } = makeSource(100, makeColumns(4, 1));
    load(0, 100);
    const wrapper = await render(source, { rowNumbers: true, readOnly: true });
    await rightClick(wrapper, '[data-row="2"] [role="gridcell"][data-column="c1"]');
    expect(menuItems()).toEqual(['grid.copy', 'grid.copyWithHeaders']);
    await rightClick(wrapper, '[data-pane="pinned"] [data-row="3"] [data-gutter]');
    expect(menuItems().filter((id) => id === 'grid.insertRow')).toEqual([]);
  });

  it('takes every built-in menu text from labels, so the owner can localize it (gap 15)', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const labels = Object.fromEntries(
      Object.keys(DEFAULT_LABELS).map((key) => [key, `«${key}»`]),
    ) as unknown as GridLabels;
    const columns = makeColumns(4, 1);
    columns[2] = { ...columns[2]!, foreignKey: { schema: null, table: 't', column: 'id' } };
    const { source, load } = makeSource(100, columns);
    load(0, 100);
    const wrapper = await render(source, { labels });
    await rightClick(wrapper, '[data-row="2"] [role="gridcell"][data-column="c2"]');
    const trigger = document.body.querySelector<HTMLElement>('[data-testid="grid.menu.submenu"]')!;
    trigger.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }));
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    trigger.click();
    await settle();
    const texts = [
      ...document.body.querySelectorAll<HTMLElement>(
        '[data-testid="grid.menu.item"], [data-testid="grid.menu.submenu"]',
      ),
    ].map((el) => el.textContent!.replace(/Enter|Ctrl\+C/g, '').trim());
    expect(texts.length).toBeGreaterThan(8);
    for (const text of texts) expect(text).toMatch(/^«\w+»$/);
  });

  it('the header menu offers to select the column', async () => {
    const { wrapper } = await setup();
    await rightClick(wrapper, '[role="columnheader"][data-column="c2"]');
    document.body.querySelector<HTMLElement>('[data-id="grid.selectColumn"]')!.click();
    await settle();
    expect(wrapper.emitted('selection-change')?.at(-1)?.[0]).toMatchObject({
      ranges: [{ rowStart: 0, rowEnd: 1_000, colStart: 2, colEnd: 3 }],
    });
  });

  it('no menu when there is nothing to offer', async () => {
    const { wrapper } = await setup();
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    wrapper.get('.grid-canvas').element.dispatchEvent(event);
    await settle();
    expect(menu()).toBeNull();
  });

  it('Shift+F10 opens the menu for the active cell', async () => {
    const contextMenu = vi.fn<(target: GridTarget) => GridMenuItem[]>(() => []);
    const { wrapper } = await setup(contextMenu);
    await cell(wrapper, 4, 'c3').trigger('pointerdown', { button: 0 });
    const viewport = wrapper.get('[data-testid="grid.viewport"]').element;
    viewport.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }),
    );
    await settle();
    expect(contextMenu).toHaveBeenLastCalledWith({ kind: 'cell', row: 4, column: 'c3' });
    expect(menu()).not.toBeNull();
  });

  it('the context-menu key (a contextmenu event on the focused grid) targets the active cell', async () => {
    const contextMenu = vi.fn<(target: GridTarget) => GridMenuItem[]>(() => []);
    const { wrapper } = await setup(contextMenu);
    await cell(wrapper, 1, 'c1').trigger('pointerdown', { button: 0 });
    await wrapper.get('[data-testid="grid.viewport"]').trigger('contextmenu');
    await settle();
    expect(contextMenu).toHaveBeenLastCalledWith({ kind: 'cell', row: 1, column: 'c1' });
  });
});
