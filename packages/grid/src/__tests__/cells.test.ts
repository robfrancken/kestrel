import type { CellKind, CellValue } from '@suite/contracts';
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { defineComponent, h, nextTick, ref } from 'vue';

import DataGrid from '../DataGrid.vue';
import type { GridColumn } from '../types';
import { makeColumns, makeSource, render, useGridHarness } from './helpers';

// WP 1.9 item 2, acceptance criterion 3: every CellValue variant renders as specified, and NULL and the empty
// string are visually distinct.

useGridHarness();

const column = (kind: CellKind): GridColumn => ({ key: 'c', name: 'c', typeName: kind, kind, width: 100 });
/** The one cell of a one-row grid holding `value`. */
async function view(value: CellValue, kind: CellKind = 'text', nullText?: string) {
  const { source, load } = makeSource(1, [column(kind)], () => value);
  load(0, 1);
  const wrapper = await render(source, nullText ? { nullText } : {});
  return wrapper.get('[data-pane="scroll"] [data-row="0"] [data-column="c"]');
}

describe('cell values', () => {
  it('renders NULL as a badge and the empty string as an empty, unbadged cell', async () => {
    const nul = await view(null, 'text', 'null');
    const empty = await view('');
    expect(nul.text()).toBe('null');
    expect(nul.get('[data-cell]').classes()).toContain('is-null');
    expect(empty.text()).toBe('');
    expect(empty.get('[data-cell]').classes()).toContain('is-empty');
    expect(empty.get('[data-cell]').classes()).not.toContain('is-null');
    expect(empty.html()).not.toBe(nul.html());
  });

  it('right-aligns numbers, bigint and decimal with tabular numerals', async () => {
    for (const [value, kind] of [
      [12, 'number'],
      [{ $t: 'bigint', v: '9007199254740993' }, 'bigint'],
      [{ $t: 'decimal', v: '1.50' }, 'decimal'],
    ] as [CellValue, CellKind][]) {
      const cell = (await view(value, kind)).get('[data-cell]');
      expect(cell.classes()).toEqual(expect.arrayContaining(['is-number', 'align-right']));
    }
    expect((await view({ $t: 'bigint', v: '9007199254740993' }, 'bigint')).text()).toBe('9007199254740993');
  });

  it('renders every other variant as its text', async () => {
    const cases: [CellValue, CellKind, string][] = [
      [true, 'boolean', 'true'],
      [{ $t: 'date', v: '2026-09-30' }, 'date', '2026-09-30'],
      [{ $t: 'json', v: '{ "a": 1 }' }, 'json', '{"a":1}'],
      [{ $t: 'binary', size: 1229, hex: '1f2a' }, 'binary', '0x1f2a… (1.2 KB)'],
      [{ $t: 'large', kind: 'text', size: 300_000, preview: 'hello' }, 'text', 'hello… (293.0 KB)'],
      [{ $t: 'array', v: [1, 2, 3] }, 'array', '{1,2,3}'],
      [{ $t: 'other', v: '(1,2)', typeName: 'point' }, 'other', '(1,2)'],
      ['3f2504e0-4f89-11d3-9a0c-0305e82c3301', 'uuid', '3f2504e0-4f89-11d3-9a0c-0305e82c3301'],
    ];
    for (const [value, kind, expected] of cases) expect((await view(value, kind)).text()).toBe(expected);
  });

  it('truncates long text with an ellipsis', async () => {
    const cell = await view('word '.repeat(1_000));
    expect(cell.text().length).toBeLessThanOrEqual(501);
    expect(cell.text().endsWith('…')).toBe(true);
  });
});

describe('<DataGrid> cells', () => {
  it('renders each cell through the CellValue renderer with the grid nullText', async () => {
    const columns = makeColumns(3);
    const { source, load } = makeSource(10, columns, (c, row) =>
      c.key === 'c0' ? null : c.key === 'c1' ? '' : { $t: 'bigint', v: `9007199254740993${row}` },
    );
    load(0, 10);
    const wrapper = await render(source, { nullText: '∅' });
    const row = wrapper.get('[data-pane="scroll"] [data-row="2"]');
    expect(row.get('[data-column="c0"]').text()).toBe('∅');
    expect(row.get('[data-column="c0"] [data-cell]').classes()).toContain('is-null');
    expect(row.get('[data-column="c1"] [data-cell]').classes()).toContain('is-empty');
    expect(row.get('[data-column="c2"]').text()).toBe('90071992547409932');
  });

  it('lets a column slot replace the renderer', async () => {
    const columns = makeColumns(2);
    const { source, load } = makeSource(10, columns);
    load(0, 10);
    const wrapper = await render(
      source,
      {},
      {
        'cell-c1': `<template #cell-c1="{ value, row, column }"><b class="custom">{{ column.key }}/{{ row }}/{{ value }}</b></template>`,
      },
    );
    const row = wrapper.get('[data-pane="scroll"] [data-row="3"]');
    expect(row.get('[data-column="c1"] .custom').text()).toBe('c1/3/c1:3');
    expect(row.get('[data-column="c0"]').find('.custom').exists()).toBe(false);
  });

  it('renders a column slot again when what it reads changes', async () => {
    // Rows render only when their own values change (ROB-170); a slot's reads still re-render its cell.
    const columns = makeColumns(2);
    const { source, load } = makeSource(10, columns);
    load(0, 10);
    const suffix = ref('a');
    const wrapper = mount(
      defineComponent(
        () => () =>
          h(
            DataGrid,
            { source },
            {
              'cell-c1': ({ value }: { value: unknown }) =>
                h('b', { class: 'custom' }, `${String(value)}/${suffix.value}`),
            },
          ),
      ),
      { attachTo: document.body },
    );
    await nextTick();
    await nextTick();
    const cell = () => wrapper.get('[data-pane="scroll"] [data-row="3"] [data-column="c1"] .custom');
    expect(cell().text()).toBe('c1:3/a');
    suffix.value = 'b';
    await nextTick();
    expect(cell().text()).toBe('c1:3/b');
    wrapper.unmount();
  });
});
