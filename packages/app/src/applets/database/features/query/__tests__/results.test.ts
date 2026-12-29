import { Download } from '@lucide/vue';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GRID_LABEL_KEYS } from '#app/shared/grid/labels';
import { byTestId, type TestApp } from '#app/shell/__tests__/harness';
import { defineFeature } from '#app/shell/types';
import type { QueryTab } from '../composables/tab-controller';
import { findResultEditing } from '../editing/use-result-editing';
import feature from '../feature';
import catalog from '../locales/en.json';
import { mountTestApp } from '#app/shell/__tests__/harness';
import { CONNECTION_IDS, mountQuery, newTab, openAccepting, settle, until, waitFor } from './helpers';
import { inert } from '#app/shell/__tests__/tooltip';

// WP 2.3 item 4 (SQL-4, SQL-5, SQL-14), acceptance criteria 1, 2 and 10: result sub-tabs, Messages, streaming
// progress, copy, row detail, local sort and filter, the resultToolbar slot, pinning and truncation.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const text = (id: string): string => byTestId(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

async function runAll(a: TestApp, tab: QueryTab): Promise<void> {
  await a.shell.commands.execute('query.runAll', { tabId: tab.id });
  await until(() => tab.run.value?.finished === true);
  await settle();
}

/** Emits a DataGrid event as the grid would (the grid's own tests cover its gestures). */
function emitFromGrid(resultId: string, event: string, payload: unknown): void {
  const root = document.querySelector(`[data-testid="query.result.${resultId}"] [data-testid="grid.root"]`);
  const instance = (
    root as unknown as { __vueParentComponent?: { emit(e: string, p: unknown): void } } | null
  )?.__vueParentComponent;
  if (!instance) throw new Error(`No grid for result ${resultId}`);
  instance.emit(event, payload);
}

/** The columns the result's grid is showing. */
function gridColumnsOf(
  resultId: string,
): { key: string; width?: number; hidden?: boolean; pinned?: boolean }[] {
  const root = document.querySelector(`[data-testid="query.result.${resultId}"] [data-testid="grid.root"]`);
  const instance = (
    root as unknown as {
      __vueParentComponent?: { props: { source: { columns: { value: { key: string }[] } } } };
    } | null
  )?.__vueParentComponent;
  if (!instance) throw new Error(`No grid for result ${resultId}`);
  return instance.props.source.columns.value;
}

// C2 gap 12: the grid's columns came back to their defaults on every sort or filter.
describe('result column layout', () => {
  it('keeps widths, order, hidden and pinned columns across a sort and a filter', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT * FROM customers;' });
    await runAll(app, tab);
    const id = tab.run.value?.results[0]?.info.resultId ?? '';
    await waitFor(`query.result.${id}`);
    const keys = gridColumnsOf(id).map((c) => c.key);
    const [first, second, third] = keys as [string, string, string];
    emitFromGrid(id, 'column-resize', { column: first, width: 250 });
    emitFromGrid(id, 'column-reorder', { order: [second, first, ...keys.slice(2)] });
    emitFromGrid(id, 'column-visibility', { hidden: [third] });
    emitFromGrid(id, 'column-pin', { pinned: [second] });
    await settle();
    emitFromGrid(id, 'sort-change', { sort: [{ column: first, direction: 'desc' }] });
    await settle(50);
    const after = (): ReturnType<typeof gridColumnsOf> =>
      gridColumnsOf(tab.run.value?.results[0]?.info.resultId ?? id);
    await until(() => after()[0]?.key === second);
    const cols = after();
    expect(cols.slice(0, 2).map((c) => c.key)).toEqual([second, first]);
    expect(cols.find((c) => c.key === first)?.width).toBe(250);
    expect(cols.find((c) => c.key === third)?.hidden).toBe(true);
    expect(cols.find((c) => c.key === second)?.pinned).toBe(true);
  });
});

// C2 gap 15 (app half): the result grid's own text comes from the query feature's catalog.
describe('result copy after a reorder (final review)', () => {
  it('maps copied column ranges back to the result order', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT * FROM customers;' });
    await runAll(app, tab);
    const id = tab.run.value?.results[0]?.info.resultId ?? '';
    await waitFor(`query.result.${id}`);
    const keys = gridColumnsOf(id).map((c) => c.key);
    const [first, second] = keys as [string, string];
    emitFromGrid(id, 'column-reorder', { order: [second, first, ...keys.slice(2)] });
    await settle();
    const calls: { method: string; params: unknown }[] = [];
    const transport = app.transport();
    const send = transport.send.bind(transport);
    transport.send = (message) => {
      if (message.t === 'req') calls.push({ method: message.method, params: message.params });
      send(message);
    };
    // The view's first column is the result's second.
    emitFromGrid(id, 'copy', {
      ranges: [{ rowStart: 0, rowEnd: 1, colStart: 0, colEnd: 1 }],
      format: 'tsv',
      includeHeaders: false,
    });
    await settle(50);
    const copy = calls.find((c) => c.method === 'results.copy')?.params as { ranges: unknown[] } | undefined;
    expect(copy?.ranges).toEqual([{ rowStart: 0, rowEnd: 1, colStart: 1, colEnd: 2 }]);
  });
});

describe('result grid labels', () => {
  it('passes every grid label, localized', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT * FROM customers;' });
    await runAll(app, tab);
    const id = tab.run.value?.results[0]?.info.resultId ?? '';
    await waitFor(`query.result.${id}`);
    const root = document.querySelector(`[data-testid="query.result.${id}"] [data-testid="grid.root"]`);
    const labels = (
      root as unknown as { __vueParentComponent?: { props: { labels: Record<string, string> } } }
    ).__vueParentComponent?.props.labels;
    expect(Object.keys(labels ?? {}).sort()).toEqual([...GRID_LABEL_KEYS].sort());
    expect(labels?.['gridName']).toContain('customers');
    expect(labels?.['sortedBy']).toContain('{columns}');
  });
});

describe('results area', () => {
  it('opens a sub-tab per row-returning statement, named after it, plus Messages', async () => {
    app = await mountQuery();
    const tab = await newTab(app, {
      sql: "SELECT * FROM customers;\nUPDATE orders SET status = 'x' WHERE id = 1;\nSELECT * FROM orders;",
    });
    await runAll(app, tab);
    const results = tab.run.value?.results ?? [];
    expect(results).toHaveLength(2);
    const [first, second] = results;
    await waitFor(`query.results.tab.${second?.info.resultId}`);
    expect(text(`query.results.tab.${first?.info.resultId}`)).toContain('SELECT … customers');
    expect(text(`query.results.tab.${second?.info.resultId}`)).toContain('SELECT … orders');
    expect(byTestId('query.results.tab.messages')).not.toBeNull();
    // The grid is read-only, over the result.
    await waitFor(`query.result.${first?.info.resultId}`);
    expect(
      byTestId(`query.result.${first?.info.resultId}`)?.querySelector('[data-testid="grid.root"]'),
    ).not.toBeNull();
  });

  it('lists every statement in Messages with status, snippet, rows affected, duration, notices and errors', async () => {
    app = await mountQuery();
    const tab = await newTab(app, {
      sql: "-- mock:notice=checked 3 rows\nSELECT 1 AS a;\nUPDATE orders SET status = 'x' WHERE id = 1;\nSELECT nope FROM missing_table;",
    });
    await runAll(app, tab);
    (await waitFor('query.results.tab.messages')).click();
    await waitFor('query.messages');
    expect(text('query.messages.row.0')).toContain('SELECT 1 AS a');
    expect(text('query.messages.row.0')).toContain('checked 3 rows');
    // #73: a statement that returned rows says so, not "affected".
    expect(text('query.messages.row.0')).not.toContain('affected');
    expect(text('query.messages.row.1')).toContain('1 row affected');
    expect(text('query.messages.row.1')).toMatch(/\d+ ms/);
    expect(byTestId('query.messages.row.2')?.getAttribute('data-status')).toBe('error');
    expect(
      byTestId('query.messages.row.2')?.querySelector('[data-testid="shared.errorBlock"]'),
    ).not.toBeNull();
    expect(byTestId('query.messages.jump.2')).not.toBeNull();
  });

  it('shows skipped statements after an error with stopOnError', async () => {
    app = await mountQuery();
    const tab = await newTab(app, {
      sql: 'SELECT 1 AS a;\n-- mock:error=QUERY_ERROR\nSELECT 2 AS b;\nSELECT 3 AS c;',
    });
    await runAll(app, tab);
    expect(tab.run.value?.messages.map((m) => m.status)).toEqual(['ok', 'error', 'skipped']);
    (await waitFor('query.results.tab.messages')).click();
    await waitFor('query.messages.row.2');
    expect(text('query.messages.row.2')).toContain('Skipped');
  });

  // WP 5.5 PR 6 (plan §2.9): the server's progress (ClickHouse) shows while the statement runs.
  it('shows the server’s read progress while a statement runs', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: '-- mock:progress=1500\nSELECT 1 AS a;' });
    await app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await waitFor('query.run.progress');
    expect(text('query.run.progress')).toMatch(/^Read [\d.]+ (K|M) of ~1 M rows · [\d.]+ (KiB|MiB)$/);
    await until(() => tab.run.value?.finished === true, 5000);
    await settle();
    expect(byTestId('query.run.progress')).toBeNull();
  });

  it('shows a live row count and elapsed time while streaming, with sort and filter disabled', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: '-- mock:rows=200000\nSELECT * FROM generated;' });
    await app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await until(() => (tab.run.value?.results.length ?? 0) > 0);
    const resultId = tab.run.value?.results[0]?.info.resultId ?? '';
    await waitFor('query.results.progress');
    expect(text('query.results.progress')).toMatch(/rows/);
    await waitFor('query.results.elapsed');
    const filter = (await waitFor(`query.result.${resultId}.filter`)) as HTMLInputElement;
    expect(filter.disabled).toBe(true);
    expect(byTestId(`query.result.${resultId}.streamingHint`)).not.toBeNull();
    expect(inert('query.toolbar.cancel')).toBe(false);
    await until(() => tab.run.value?.finished === true, 5000);
    await until(() => !(byTestId(`query.result.${resultId}.filter`) as HTMLInputElement).disabled);
    // Finished, one result: the header says how many, and the toolbar doesn't say it again (calm-UI pass).
    await until(() => text('query.results.summary').includes('200,000 rows'));
    expect(byTestId(`query.result.${resultId}.count`)).toBeNull();
  });

  it('sorts and filters a complete result locally through results.view', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: '-- mock:rows=50\nSELECT * FROM generated;' });
    await runAll(app, tab);
    const resultId = tab.run.value?.results[0]?.info.resultId ?? '';
    await waitFor(`query.result.${resultId}`);
    emitFromGrid(resultId, 'sort-change', { sort: [{ column: 'id', direction: 'desc' }] });
    await until(() => tab.views.get(resultId)?.info.value?.resultId !== resultId);
    const sorted = tab.views.get(resultId);
    expect(sorted?.sort.value).toEqual([{ column: 'id', direction: 'desc' }]);
    const firstRow = await app.shell.core.client.results.rows({
      resultId: sorted?.info.value?.resultId ?? '',
      offset: 0,
      limit: 1,
    });
    expect(firstRow.rows[0]?.[0]).toBe(50);

    const filter = (await waitFor(`query.result.${resultId}.filter`)) as HTMLInputElement;
    filter.value = 'row 1';
    filter.dispatchEvent(new Event('input'));
    await until(() => (tab.views.get(resultId)?.info.value?.rowCount ?? 50) < 50);
    expect(tab.views.get(resultId)?.filterText.value).toBe('row 1');
  });

  it('copies through results.copy and sets the active row for row detail', async () => {
    app = await mountQuery();
    const writeText = vi.spyOn(app.shell.platform.clipboard, 'writeText').mockResolvedValue();
    const tab = await newTab(app, { sql: '-- mock:rows=5\nSELECT * FROM generated;' });
    await runAll(app, tab);
    const resultId = tab.run.value?.results[0]?.info.resultId ?? '';
    await waitFor(`query.result.${resultId}`);
    emitFromGrid(resultId, 'copy', {
      ranges: [{ rowStart: 0, rowEnd: 1, colStart: 0, colEnd: 2 }],
      format: 'tsv',
      includeHeaders: false,
    });
    await until(() => writeText.mock.calls.length > 0);
    expect(writeText.mock.calls[0]?.[0]).toBe('1\trow 1');

    await tab.views.get(resultId)?.source.value.ensureRange(0, 5);
    emitFromGrid(resultId, 'selection-change', {
      ranges: [{ rowStart: 2, rowEnd: 3, colStart: 0, colEnd: 1 }],
      active: { row: 2, column: 'id' },
    });
    await settle();
    const active = app.shell.services.get('activeRow').get();
    expect(active).toMatchObject({ source: 'result', tabId: tab.id, resultId, rowIndex: 2, editable: false });
    expect(active?.values[0]).toBe(3);
  });

  // A sort or filter shows a derived result: row detail reads that one, at the row's position in it.
  it('points the active row at the derived result a sort shows', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: '-- mock:rows=5\nSELECT * FROM generated;' });
    await runAll(app, tab);
    const resultId = tab.run.value?.results[0]?.info.resultId ?? '';
    await waitFor(`query.result.${resultId}`);
    const view = tab.views.get(resultId);
    view?.setSort([{ column: 'id', direction: 'desc' }]);
    await until(() => view?.info.value.resultId !== resultId);
    await view?.source.value.ensureRange(0, 5);
    emitFromGrid(resultId, 'selection-change', {
      ranges: [{ rowStart: 0, rowEnd: 1, colStart: 0, colEnd: 1 }],
      active: { row: 0, column: 'id' },
    });
    await settle();
    const active = app.shell.services.get('activeRow').get();
    const derivedId = view?.info.value.resultId ?? '';
    expect(active).toMatchObject({ resultId, rowIndex: 0, stored: { resultId: derivedId, row: 0 } });
    expect(active?.values[0]).toBe(5);
    const { value } = await app.shell.core.client.results.cell({ resultId: derivedId, row: 0, column: 0 });
    expect(value).toBe(5);
  });

  // WP 3.6, A11Y-2: a tab list holds only tabs; the pin button for the shown result sits beside it.
  it('keeps the pin button out of the results tab list', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT 1 AS a;\nSELECT 2 AS b;' });
    await runAll(app, tab);
    const [first] = tab.run.value?.results ?? [];
    await waitFor(`query.results.pin.${first?.info.resultId}`);
    const list = document.querySelector('[data-testid="query.resultsArea"] [role="tablist"]');
    expect(list?.querySelectorAll('button:not([role="tab"])')).toHaveLength(0);
  });

  it('closes previous results on a new run unless pinned', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT 1 AS a;\nSELECT 2 AS b;' });
    await runAll(app, tab);
    const [kept, dropped] = tab.run.value?.results ?? [];
    (await waitFor(`query.results.pin.${kept?.info.resultId}`)).click();
    await settle();
    await runAll(app, tab);
    await expect(
      app.shell.core.client.results.info({ resultId: dropped?.info.resultId ?? '' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      app.shell.core.client.results.info({ resultId: kept?.info.resultId ?? '' }),
    ).resolves.toBeTruthy();
    expect(tab.pinned.value.map((r) => r.info.resultId)).toEqual([kept?.info.resultId]);
    expect(byTestId(`query.results.tab.${kept?.info.resultId}`)).not.toBeNull();
  });

  it('shows "Showing first N rows" for a truncated result', async () => {
    app = await mountQuery({ open: false });
    await app.shell.settings.set('query.maxResultRows', 10);
    await openAccepting(app, CONNECTION_IDS.localSqlite);
    const tab = await newTab(app, { sql: '-- mock:rows=50\nSELECT * FROM generated;' });
    await runAll(app, tab);
    const resultId = tab.run.value?.results[0]?.info.resultId ?? '';
    expect(await waitFor(`query.result.${resultId}.truncated`)).not.toBeNull();
    expect(text(`query.result.${resultId}.truncated`)).toContain(
      'Showing first 10 rows (limit from settings)',
    );
  });

  it('renders resultToolbar contributions with the tab and result', async () => {
    const run = vi.fn();
    const exporter = defineFeature({
      id: 'exporter',
      commands: [{ id: 'exporter.export', title: 'query.category', icon: Download, run }],
      menus: [
        {
          menu: 'resultToolbar',
          command: 'exporter.export',
          args: (ctx) => ({ tabId: ctx.target?.tabId }),
        },
      ],
    });
    app = await mountTestApp({
      features: [
        { feature, applet: 'database' },
        { feature: exporter, applet: 'database' },
      ],
      catalogs: [catalog],
    });
    await openAccepting(app, CONNECTION_IDS.localSqlite);
    const tab = await newTab(app, { sql: 'SELECT 1 AS a;' });
    await runAll(app, tab);
    const resultId = tab.run.value?.results[0]?.info.resultId ?? '';
    const button = await waitFor(`query.result.${resultId}.action.exporter.export`);
    // UI-27 (board NebQuery): an action with an icon is an icon button named by its label.
    expect(button.getAttribute('aria-label')).toBeTruthy();
    expect(button.querySelector('svg')).not.toBeNull();
    button.click();
    await settle();
    expect(run).toHaveBeenCalledOnce();
    expect(run.mock.calls[0]?.[0]).toEqual({ tabId: tab.id, resultId });
  });

  // Hunt 8 F9: Export… on a sorted or filtered result exports what the grid shows, not the stored order.
  it('names the result the grid shows in the target of resultToolbar contributions', async () => {
    const run = vi.fn();
    const exporter = defineFeature({
      id: 'exporter',
      commands: [{ id: 'exporter.export', title: 'query.category', run }],
      menus: [
        {
          menu: 'resultToolbar',
          command: 'exporter.export',
          args: (ctx) => ({ shown: ctx.target?.resultId }),
        },
      ],
    });
    app = await mountTestApp({
      features: [
        { feature, applet: 'database' },
        { feature: exporter, applet: 'database' },
      ],
      catalogs: [catalog],
    });
    await openAccepting(app, CONNECTION_IDS.localSqlite);
    const tab = await newTab(app, { sql: '-- mock:rows=5\nSELECT * FROM generated;' });
    await runAll(app, tab);
    const resultId = tab.run.value?.results[0]?.info.resultId ?? '';
    const action = `query.result.${resultId}.action.exporter.export`;
    (await waitFor(action)).click();
    await settle();
    expect(run.mock.calls[0]?.[0]).toEqual({ shown: resultId, resultId });

    const view = tab.views.get(resultId);
    view?.setSort([{ column: 'id', direction: 'desc' }]);
    await until(() => view?.info.value.resultId !== resultId);
    const sortedId = view?.info.value.resultId ?? '';
    (await waitFor(action)).click();
    await settle();
    expect(run.mock.calls[1]?.[0]).toEqual({ shown: sortedId, resultId });

    view?.setFilter('row 1');
    await until(() => view?.info.value.resultId !== sortedId);
    (await waitFor(action)).click();
    await settle();
    expect(run.mock.calls[2]?.[0]).toEqual({ shown: view?.info.value.resultId, resultId });
    expect(view?.info.value.rowCount).toBe(1);
  });

  // ROB-123: a result's commits are laid over its stored result, which Export exports: the toolbar says so.
  it('tells resultToolbar contributions when commits are laid over the result', async () => {
    const run = vi.fn();
    const exporter = defineFeature({
      id: 'exporter',
      commands: [{ id: 'exporter.export', title: 'query.category', run }],
      menus: [
        {
          menu: 'resultToolbar',
          command: 'exporter.export',
          args: (ctx) => ({ committed: ctx.target?.committed }),
        },
      ],
    });
    app = await mountTestApp({
      features: [
        { feature, applet: 'database' },
        { feature: exporter, applet: 'database' },
      ],
      catalogs: [catalog],
    });
    await openAccepting(app, CONNECTION_IDS.localSqlite);
    const tab = await newTab(app, { sql: 'SELECT * FROM countries' });
    await runAll(app, tab);
    const resultId = tab.run.value?.results[0]?.info.resultId ?? '';
    const action = `query.result.${resultId}.action.exporter.export`;
    (await waitFor(action)).click();
    await settle();
    expect(run.mock.calls[0]?.[0]).toEqual({ committed: false, resultId });

    await until(() => findResultEditing(resultId) !== undefined);
    const editing = findResultEditing(resultId);
    if (!editing) throw new Error('no editing controller');
    await editing.source.value.ensureRange(0, 5);
    editing.onEdit({ row: 0, column: 'name', value: 'Renamed' });
    await editing.review.start();
    await editing.commit();
    await until(() => editing.edits.pending.value === 0);
    await settle();
    (await waitFor(action)).click();
    await settle();
    expect(run.mock.calls[1]?.[0]).toEqual({ committed: true, resultId });
  });
});
