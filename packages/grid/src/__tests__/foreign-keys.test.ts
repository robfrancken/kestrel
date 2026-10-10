import { describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import type { GridColumn } from '../types';
import { makeColumns, makeSource, render, useGridHarness } from './helpers';

// WP 1.9 item 8 (DATA-7): cells in foreign-key columns show an arrow button that emits follow-fk.

useGridHarness();

async function setup() {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  const columns: GridColumn[] = makeColumns(3);
  columns[1] = { ...columns[1]!, foreignKey: { schema: null, table: 'users', column: 'id' } };
  const { source, load } = makeSource(100, columns, (column, row) =>
    column.key === 'c1' && row === 2 ? null : `${column.key}:${row}`,
  );
  load(0, 100);
  const wrapper = await render(source, { labels: { followForeignKey: 'Folgen' } });
  return { wrapper };
}

describe('<DataGrid> foreign keys', () => {
  it('shows the button only in foreign-key columns, and not on NULL', async () => {
    const { wrapper } = await setup();
    const buttons = (row: number) =>
      wrapper.findAll(`[data-row="${row}"] [data-testid="grid.cell.followFk"]`);
    expect(buttons(0)).toHaveLength(1);
    expect(buttons(0)[0]!.element.closest('[data-column]')?.getAttribute('data-column')).toBe('c1');
    expect(buttons(0)[0]!.attributes('aria-label')).toBe('Folgen');
    expect(buttons(2)).toHaveLength(0);
  });

  it('emits follow-fk with the row and column without changing the selection', async () => {
    const { wrapper } = await setup();
    const button = wrapper.get('[data-row="5"] [data-testid="grid.cell.followFk"]');
    await button.trigger('pointerdown', { button: 0 });
    await button.trigger('click');
    expect(wrapper.emitted('follow-fk')).toEqual([[{ row: 5, column: 'c1' }]]);
    expect(wrapper.emitted('selection-change')).toBeUndefined();
  });

  it('the context menu on a foreign-key cell follows it too, for keyboard users', async () => {
    const { wrapper } = await setup();
    const cell = wrapper.get('[data-row="4"] [role="gridcell"][data-column="c1"]');
    await cell.trigger('pointerdown', { button: 2 });
    await cell.trigger('contextmenu');
    for (let i = 0; i < 4; i++) await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    document.body.querySelector<HTMLElement>('[data-id="grid.followForeignKey"]')!.click();
    await nextTick();
    expect(wrapper.emitted('follow-fk')).toEqual([[{ row: 4, column: 'c1' }]]);
  });
});
