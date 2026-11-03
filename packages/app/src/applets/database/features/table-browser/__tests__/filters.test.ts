import { suiteError, type CellKind, type FilterGroup } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  addQuickFilter,
  emptyFilter,
  newCondition,
  operatorsFor,
  parseFilterValue,
  valueShape,
} from '../composables/operators';
import {
  byTestId,
  click,
  eventually,
  mountTable,
  openTable,
  settle,
  sqliteRef,
  text,
  waitFor,
  type TestApp,
} from './helpers';
import { defineFeature } from '#app/shell/types';

// The filter builder (WP 2.2 item 4, DATA-4, acceptance criteria 1 and 2).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const KINDS: CellKind[] = [
  'number',
  'bigint',
  'decimal',
  'boolean',
  'text',
  'json',
  'binary',
  'date',
  'time',
  'timestamp',
  'interval',
  'uuid',
  'array',
  'enum',
  'other',
];

describe('operators', () => {
  it('offers operators that make sense for each kind, with NULL checks everywhere', () => {
    for (const kind of KINDS) {
      const ops = operatorsFor(kind);
      expect(ops, kind).toContain('isNull');
      expect(ops, kind).toContain('isNotNull');
      expect(ops, kind).not.toContain('raw');
    }
    expect(operatorsFor('text')).toEqual(
      expect.arrayContaining(['eq', 'contains', 'startsWith', 'endsWith', 'isEmpty', 'in']),
    );
    expect(operatorsFor('number')).toEqual(expect.arrayContaining(['lt', 'gte', 'between', 'in', 'notIn']));
    expect(operatorsFor('number')).not.toContain('contains');
    expect(operatorsFor('boolean')).toEqual(expect.arrayContaining(['isTrue', 'isFalse']));
    expect(operatorsFor('boolean')).not.toContain('lt');
    expect(operatorsFor('timestamp')).toEqual(expect.arrayContaining(['lt', 'between']));
    expect(operatorsFor('binary')).toEqual(['isNull', 'isNotNull']);
  });

  it('knows the value each operator takes', () => {
    expect(valueShape('eq')).toBe('single');
    expect(valueShape('isNull')).toBe('none');
    expect(valueShape('isTrue')).toBe('none');
    expect(valueShape('in')).toBe('list');
    expect(valueShape('between')).toBe('range');
    expect(valueShape('raw')).toBe('raw');
  });

  it('parses typed values by kind, lists and ranges', () => {
    const num = { kind: 'number' as const };
    expect(parseFilterValue('42', 'eq', num)).toEqual({ value: 42 });
    expect(parseFilterValue('1, 2,3', 'in', num)).toEqual({ value: [1, 2, 3] });
    expect(parseFilterValue(['1', '5'], 'between', num)).toEqual({ value: [1, 5] });
    expect(parseFilterValue('x', 'eq', num)).toEqual({ error: 'invalidNumber' });
    expect(parseFilterValue('2026-01-01', 'gt', { kind: 'date' })).toEqual({
      value: { $t: 'date', v: '2026-01-01' },
    });
    expect(parseFilterValue('', 'isNull', { kind: 'text' })).toEqual({ value: null });
    expect(parseFilterValue('a b', 'contains', { kind: 'text' })).toEqual({ value: 'a b' });
  });

  it('adds quick filters to the root AND group, wrapping an OR root', () => {
    const one = addQuickFilter(null, 'country_code', 'eq', 'DE');
    expect(one.op).toBe('and');
    expect(one.items).toEqual([
      expect.objectContaining({ column: 'country_code', operator: 'eq', value: 'DE', enabled: true }),
    ]);
    const or: FilterGroup = { ...emptyFilter(), op: 'or', items: [newCondition('id', 'number')] };
    const wrapped = addQuickFilter(or, 'email', 'isNull', null);
    expect(wrapped.op).toBe('and');
    expect(wrapped.items[0]).toMatchObject({ type: 'group', op: 'or' });
    expect(wrapped.items[1]).toMatchObject({ column: 'email', operator: 'isNull' });
  });
});

describe('the filter bar', () => {
  it('opens with the toolbar and Mod+F state, and persists filters in the tab payload', async () => {
    app = await mountTable();
    const controller = await openTable(app, sqliteRef('customers'));
    await click('tableBrowser.toolbar.filters');
    await waitFor('tableBrowser.filters');
    await click('tableBrowser.filters.add');
    const [condition] = controller.filterDraft.value.items;
    expect(condition).toMatchObject({ type: 'condition', enabled: true });
    controller.updateDraft((draft) => {
      const first = draft.items[0];
      if (first?.type === 'condition') {
        first.column = 'id';
        first.operator = 'lte';
        first.value = 10;
      }
    });
    await click('tableBrowser.filters.applyAll');
    await eventually(() => expect(controller.result.value?.rowCount).toBe(10));
    expect(app.shell.workspace.activeTab?.payload).toMatchObject({
      filtersOpen: true,
      filters: { op: 'and', items: [{ column: 'id', operator: 'lte', value: 10 }] },
    });
  });

  it('says why Clear is disabled, and drops the reason once there is a condition to clear', async () => {
    app = await mountTable();
    const controller = await openTable(app, sqliteRef('customers'));
    controller.setFiltersOpen(true);
    await waitFor('tableBrowser.filters');
    const reason = (): string | null =>
      byTestId('tableBrowser.filters.clear.reason')?.getAttribute('title') ?? null;
    expect(reason()).toBe('No filters to clear');
    expect(byTestId('tableBrowser.filters.clear')?.hasAttribute('disabled')).toBe(true);
    controller.addCondition('id');
    await settle();
    expect(reason()).toBeNull();
    expect(byTestId('tableBrowser.filters.clear')?.hasAttribute('disabled')).toBe(false);
  });

  it('says why "Open in new query tab" is disabled without the query editor', async () => {
    app = await mountTable();
    const controller = await openTable(app, sqliteRef('customers'));
    controller.setFiltersOpen(true);
    await settle();
    await click('tableBrowser.filters.showSql');
    await eventually(() => expect(controller.sqlPreview.value).not.toBe(''));
    expect(byTestId('tableBrowser.filters.openInQuery')?.hasAttribute('disabled')).toBe(true);
    expect(text('tableBrowser.filters.openInQuery.reason')).toBe(
      "Opening needs the query editor, which isn't loaded",
    );
  });

  it('shows a value input suited to the column kind, and Enter applies', async () => {
    app = await mountTable();
    const controller = await openTable(app, sqliteRef('customers'));
    controller.setFiltersOpen(true);
    controller.addCondition('id');
    await settle();
    const id = controller.filterDraft.value.items[0]?.id ?? '';
    const input = (await waitFor(`tableBrowser.filters.value.${id}`)) as HTMLInputElement;
    expect(input.getAttribute('inputmode') ?? input.type).toMatch(/numeric|decimal|number/);
    const op = (await waitFor(`tableBrowser.filters.operator.${id}`)) as HTMLSelectElement;
    const offered = [...op.options].map((o) => o.value);
    expect(offered).toEqual(operatorsFor('number'));
    input.value = '3';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await eventually(() => expect(controller.result.value?.rowCount).toBe(1));
    expect(controller.sql.value).toMatch(/WHERE/);
  });

  it('applies nested AND/OR groups, skips disabled conditions, and takes raw SQL', async () => {
    app = await mountTable();
    const controller = await openTable(app, sqliteRef('customers'));
    const filters: FilterGroup = {
      type: 'group',
      id: 'root',
      enabled: true,
      op: 'and',
      items: [
        { type: 'condition', id: 'a', enabled: true, column: 'id', operator: 'lte', value: 20 },
        {
          type: 'group',
          id: 'g',
          enabled: true,
          op: 'or',
          items: [
            { type: 'condition', id: 'b', enabled: true, column: 'id', operator: 'eq', value: 1 },
            { type: 'condition', id: 'c', enabled: true, column: 'id', operator: 'eq', value: 2 },
            { type: 'condition', id: 'd', enabled: false, column: 'id', operator: 'eq', value: 3 },
          ],
        },
      ],
    };
    await controller.setFilters(filters);
    await eventually(() => expect(controller.result.value?.rowCount).toBe(2));
    expect(controller.sql.value).toMatch(/OR/);
    expect(controller.sql.value).not.toMatch(/= 3/);
    // A raw condition goes into the SQL verbatim, in parentheses. The mock core can't evaluate SQL, so the page
    // fails there and the tab shows the error; the SQL is checked through table.sql.
    controller.filterDraft.value = {
      type: 'group',
      id: 'r',
      enabled: true,
      op: 'and',
      items: [
        {
          type: 'condition',
          id: 'raw',
          enabled: true,
          column: null,
          operator: 'raw',
          value: null,
          rawSql: 'id < 6',
        },
      ],
    };
    await controller.previewSql();
    expect(controller.sqlPreview.value).toContain('(id < 6)');
    await controller.applyDraft();
    await eventually(() => expect(controller.error.value?.code).toBe('UNSUPPORTED'));
    await waitFor('shared.errorBlock');
  });

  it('applies one condition with its Apply button, and edits the draft from the form', async () => {
    app = await mountTable();
    const controller = await openTable(app, sqliteRef('customers'));
    controller.setFiltersOpen(true);
    controller.addCondition('id');
    controller.addCondition('id');
    await settle();
    const [first, second] = controller.filterDraft.value.items.map((i) => i.id);
    controller.updateDraft((draft) => {
      for (const [i, item] of draft.items.entries())
        if (item.type === 'condition') {
          item.operator = 'eq';
          item.value = i + 1;
        }
    });
    await settle();
    await click(`tableBrowser.filters.apply.${second ?? ''}`);
    await eventually(() => expect(controller.result.value?.rowCount).toBe(1));
    const applied = controller.payload.value.filters;
    expect(applied?.items.find((i) => i.id === first)?.enabled).toBe(false);
    expect(applied?.items.find((i) => i.id === second)?.enabled).toBe(true);
    // The enable checkbox and the group operator are form controls.
    expect(byTestId(`tableBrowser.filters.enabled.${first ?? ''}`)).not.toBeNull();
    expect(byTestId(`tableBrowser.filters.groupOp.${controller.filterDraft.value.id}`)).not.toBeNull();
    await click('tableBrowser.filters.addGroup');
    expect(controller.filterDraft.value.items.at(-1)?.type).toBe('group');
    await click('tableBrowser.filters.addRaw');
    expect(controller.filterDraft.value.items.at(-1)).toMatchObject({ operator: 'raw', column: null });
  });

  it('previews the SQL with table.sql, and it matches what table.page ran', async () => {
    app = await mountTable();
    const controller = await openTable(app, sqliteRef('customers'));
    await controller.setSort([{ column: 'email', direction: 'desc' }]);
    controller.setFiltersOpen(true);
    controller.addCondition('id');
    controller.updateDraft((draft) => {
      const first = draft.items[0];
      if (first?.type === 'condition') {
        first.operator = 'between';
        first.value = [5, 9];
      }
    });
    await settle();
    await click('tableBrowser.filters.showSql');
    const preview = await waitFor('tableBrowser.filters.sqlPreview');
    await eventually(() => expect(preview.textContent).toContain('BETWEEN'));
    const shown = controller.sqlPreview.value;
    await click('tableBrowser.filters.applyAll');
    await eventually(() => expect(controller.result.value?.rowCount).toBe(5));
    expect(controller.sql.value).toBe(shown);
  });

  it('says the filter SQL couldn’t be prepared when table.sql fails, instead of waiting for it', async () => {
    const query = defineFeature({
      id: 'query',
      commands: [{ id: 'query.newTab', title: 'fixture.hello', run: () => undefined }],
    });
    app = await mountTable({ features: [{ feature: query, applet: 'database' }] });
    const controller = await openTable(app, sqliteRef('customers'));
    controller.setFiltersOpen(true);
    await settle();
    vi.spyOn(controller, 'previewSql').mockRejectedValueOnce(
      suiteError('CONNECTION_REFUSED', 'the core went away'),
    );
    await click('tableBrowser.filters.showSql');
    await eventually(() =>
      expect(text('tableBrowser.filters.openInQuery.reason')).toBe(
        "The SQL for these filters couldn't be prepared: see the error above",
      ),
    );
    expect(byTestId('tableBrowser.filters.sqlError')?.textContent).toContain('the core went away');
    expect(byTestId('tableBrowser.filters.openInQuery')?.hasAttribute('disabled')).toBe(true);
  });

  // WP 3.6, UI-A and UI-B: the preview names no RPC method, sits inside its box, and opens in a query tab.
  it('opens the filter SQL in a new query tab and closes the dialog', async () => {
    const calls: unknown[] = [];
    const query = defineFeature({
      id: 'query',
      commands: [{ id: 'query.newTab', title: 'fixture.hello', run: (args) => void calls.push(args) }],
    });
    app = await mountTable({ features: [{ feature: query, applet: 'database' }] });
    const controller = await openTable(app, sqliteRef('customers'));
    controller.setFiltersOpen(true);
    controller.addCondition('id');
    await settle();
    await click('tableBrowser.filters.showSql');
    const preview = await waitFor('tableBrowser.filters.sqlPreview');
    await eventually(() => expect(controller.sqlPreview.value).not.toBe(''));
    expect(document.body.textContent).not.toContain('table.sql');
    expect(preview.classList.contains('min-w-0')).toBe(true);
    expect(byTestId('tableBrowser.filters.openInQuery.reason')).toBeNull();
    await click('tableBrowser.filters.openInQuery');
    expect(calls).toEqual([
      { sql: controller.sqlPreview.value, connectionId: sqliteRef('customers').connectionId },
    ]);
    await eventually(() => expect(byTestId('tableBrowser.filters.sqlPreview')).toBeNull());
  });

  it('opens focused on a column from the header filter, and adds quick filters', async () => {
    app = await mountTable();
    const controller = await openTable(app, sqliteRef('customers'));
    controller.headerFilter('email');
    await settle();
    expect(controller.payload.value.filtersOpen).toBe(true);
    const added = controller.filterDraft.value.items.at(-1);
    expect(added).toMatchObject({ column: 'email' });
    await eventually(() =>
      expect(document.activeElement?.getAttribute('data-testid')).toBe(
        `tableBrowser.filters.value.${added?.id ?? ''}`,
      ),
    );
    await controller.quickFilter('id', 'eq', 7);
    await eventually(() => expect(controller.result.value?.rowCount).toBe(1));
    await controller.quickFilter('id', 'neq', 7);
    await eventually(() => expect(controller.result.value?.rowCount).toBe(0));
    expect(text('tableBrowser.status.range')).toBe('No rows');
  });
});
