import { afterEach, describe, expect, it, vi } from 'vitest';

import { byTestId, type TestApp } from '#app/shell/__tests__/harness';
import type { QueryTab } from '#app/applets/database/features/query/composables/tab-controller';
import {
  CONNECTION_IDS,
  mountQuery,
  newTab,
  settle,
  until,
  waitFor,
} from '#app/applets/database/features/query/__tests__/helpers';
import { findResultEditing, type ResultEditing } from '../use-result-editing';

// Editing query results in place (WP 3.1 acceptance criteria 2 and 3, SQL-15, SAFE-5): grid edits go into the
// staged-edit store, the badge counts them, review shows the exact SQL, commit goes through edits.preview →
// edits.commit, the rows show what the database returned, errors keep the staged state, discard reverts, the row
// detail panel stages edits, and closing the tab with pending edits asks first.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const text = (id: string): string => byTestId(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

async function click(id: string): Promise<void> {
  (await waitFor(id)).click();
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

/** Runs `sql` in a new tab and returns its first result's editing controller once the result is on screen. */
async function runResult(
  a: TestApp,
  sql: string,
): Promise<{ tab: QueryTab; resultId: string; editing: ResultEditing }> {
  const tab = await newTab(a, { sql });
  await a.shell.commands.execute('query.runAll', { tabId: tab.id });
  await until(() => tab.run.value?.finished === true);
  const resultId = tab.run.value?.results[0]?.info.resultId ?? '';
  await waitFor(`query.result.${resultId}`);
  await until(() => findResultEditing(resultId) !== undefined);
  const editing = findResultEditing(resultId);
  if (!editing) throw new Error('no editing controller');
  await editing.source.value.ensureRange(0, 20);
  await settle();
  return { tab, resultId, editing };
}

describe('editing a query result', () => {
  it('stages edits, inserts and deletes from the grid, keyed by the result, and counts them', async () => {
    app = await mountQuery();
    const { resultId, editing } = await runResult(app, 'SELECT * FROM countries');
    expect(editing.hint.value).toBeNull();
    await waitFor(`query.result.${resultId}.edits.addRow`);
    emitFromGrid(resultId, 'edit', { row: 0, column: 'name', value: 'Renamed' });
    emitFromGrid(resultId, 'insert-row', { after: null });
    emitFromGrid(resultId, 'delete-rows', { rows: [1] });
    await until(() => editing.edits.pending.value === 3);
    await settle();
    expect(text(`query.result.${resultId}.edits.pending`)).toBe('3 changes');
  });

  it('reviews the exact SQL, commits it against the result’s table and shows the returned rows', async () => {
    app = await mountQuery();
    const { tab, resultId, editing } = await runResult(app, 'SELECT code, name AS label FROM countries');
    const code = editing.source.value.getRow(0)?.[0];
    expect(editing.target()).toMatchObject({ ref: { name: 'countries' }, keyColumns: ['code'] });
    emitFromGrid(resultId, 'edit', { row: 0, column: 'label', value: 'Committed name' });
    await settle();
    await click(`query.result.${resultId}.edits.review`);
    await waitFor('edits.review');
    await until(() => (editing.review.review.value?.statements.length ?? 0) > 0);
    expect(editing.review.review.value?.statements[0]).toMatch(/^UPDATE .*countries/);
    expect(editing.review.review.value?.statements[0]).toContain('"name"');
    await click('edits.review.commit');
    await until(() => editing.edits.pending.value === 0);
    expect(editing.source.value.getRow(0)).toEqual([code, 'Committed name']);
    // Re-running shows the change: it is in the database.
    await app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await until(
      () => tab.run.value?.finished === true && tab.run.value.results[0]?.info.resultId !== resultId,
    );
    const again = tab.run.value?.results[0];
    await until(() => findResultEditing(again?.info.resultId ?? '') !== undefined);
    const fresh = findResultEditing(again?.info.resultId ?? '');
    await fresh?.source.value.ensureRange(0, 5);
    expect(fresh?.source.value.getRow(0)).toEqual([code, 'Committed name']);
  });

  it('appends inserted rows and drops deleted ones after a commit', async () => {
    app = await mountQuery();
    const { resultId, editing } = await runResult(app, 'SELECT * FROM countries');
    const count = editing.source.value.rowCount.value;
    const second = editing.source.value.getRow(1);
    await editing.onDeleteRows({ rows: [0] });
    const added = editing.addRow();
    if (added === null) throw new Error('could not add a row');
    editing.onEdit({ row: added, column: 'code', value: 'ZZ' });
    editing.onEdit({ row: added, column: 'name', value: 'Zedland' });
    await editing.review.start();
    await editing.commit();
    await until(() => editing.edits.pending.value === 0);
    await settle();
    expect(editing.source.value.rowCount.value).toBe(count);
    expect(editing.source.value.getRow(0)).toEqual(second);
    expect(editing.source.value.getRow(count - 1)).toEqual(['ZZ', 'Zedland']);
    expect(text(`query.result.${resultId}.edits.pending`)).toBe('');
  });

  it('keeps the staged edits and shows the error when the commit fails', async () => {
    app = await mountQuery();
    const { editing } = await runResult(app, 'SELECT * FROM countries');
    const taken = editing.source.value.getRow(1)?.[0] ?? null;
    const added = editing.addRow();
    if (added === null) throw new Error('could not add a row');
    editing.onEdit({ row: added, column: 'code', value: taken });
    editing.onEdit({ row: added, column: 'name', value: 'Duplicate' });
    await editing.review.start();
    await editing.review.commit();
    await waitFor('shared.errorBlock');
    expect(editing.edits.pending.value).toBe(1);
  });

  it('discards staged edits', async () => {
    app = await mountQuery();
    const { resultId, editing } = await runResult(app, 'SELECT * FROM countries');
    const original = editing.source.value.getRow(0);
    editing.onEdit({ row: 0, column: 'name', value: 'gone' });
    await settle();
    await click(`query.result.${resultId}.edits.discard`);
    expect(editing.edits.pending.value).toBe(0);
    expect(editing.edits.rowValues(0)).toEqual(original);
  });

  it('stages row detail edits through the active row', async () => {
    app = await mountQuery();
    const { resultId, editing } = await runResult(app, 'SELECT * FROM countries');
    emitFromGrid(resultId, 'selection-change', {
      ranges: [{ rowStart: 0, rowEnd: 1, colStart: 0, colEnd: 1 }],
      active: { row: 0, column: 'code' },
    });
    await settle();
    const active = app.shell.services.get('activeRow').get();
    expect(active).toMatchObject({ source: 'result', resultId, rowIndex: 0, editable: true });
    active?.setValue?.('name', 'From the panel');
    await settle();
    expect(editing.edits.staged(0, 'name')).toBe('From the panel');
    expect(app.shell.services.get('activeRow').get()?.values[1]).toBe('From the panel');
  });

  it('locks sort and filter while edits are pending', async () => {
    app = await mountQuery();
    const { resultId, editing } = await runResult(app, 'SELECT * FROM countries');
    editing.onEdit({ row: 0, column: 'name', value: 'x' });
    await settle();
    expect((byTestId(`query.result.${resultId}.filter`) as HTMLInputElement | null)?.disabled).toBe(true);
  });

  it('asks to commit, discard or cancel when the tab closes with pending edits', async () => {
    app = await mountQuery();
    const { tab, editing } = await runResult(app, 'SELECT * FROM countries');
    editing.onEdit({ row: 0, column: 'name', value: 'pending' });
    const closing = app.shell.tabs.close(tab.id);
    await waitFor('query.edits.pending');
    await click('query.edits.pending.cancel');
    expect(await closing).toBe(false);
    const again = app.shell.tabs.close(tab.id);
    await click('query.edits.pending.discard');
    expect(await again).not.toBe(false);
    expect(editing.edits.pending.value).toBe(0);
  });

  it('asks before a new run replaces a result with pending edits', async () => {
    app = await mountQuery();
    const { tab, resultId, editing } = await runResult(app, 'SELECT * FROM countries');
    editing.onEdit({ row: 0, column: 'name', value: 'pending' });
    const run = app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await click('query.edits.pending.cancel');
    expect(await run).toBe('cancelled');
    expect(tab.run.value?.results[0]?.info.resultId).toBe(resultId);
    expect(editing.edits.pending.value).toBe(1);
  });
});

describe('Copy as SQL INSERT', () => {
  it('names the table every column comes from, and keeps the fallback otherwise', async () => {
    app = await mountQuery();
    const write = vi.spyOn(app.shell.platform.clipboard, 'writeText').mockResolvedValue();
    const copy = {
      ranges: [{ rowStart: 0, rowEnd: 1, colStart: 0, colEnd: 1 }],
      format: 'sqlInsert',
      includeHeaders: false,
    };
    const { resultId } = await runResult(app, 'SELECT code FROM countries');
    emitFromGrid(resultId, 'copy', copy);
    await until(() => write.mock.calls.length === 1);
    expect(write.mock.calls[0]?.[0]).toMatch(/INSERT INTO "?countries"?/);
    const literal = await runResult(app, 'SELECT 1 AS one');
    emitFromGrid(literal.resultId, 'copy', copy);
    await until(() => write.mock.calls.length === 2);
    expect(write.mock.calls[1]?.[0]).not.toMatch(/countries/);
  });
});

describe('editing on production', () => {
  it('asks for the typed name when the preview says so, then commits with the preview’s token', async () => {
    app = await mountQuery({ connectionId: CONNECTION_IDS.prodEu });
    const { editing } = await runResult(app, 'SELECT * FROM countries');
    expect(editing.hint.value).toBeNull();
    const confirm = vi.spyOn(app.shell.services.get('executionConfirm'), 'confirm').mockResolvedValue(false);
    editing.onEdit({ row: 0, column: 'name', value: 'Prod name' });
    await editing.review.start();
    const confirmation = editing.review.review.value?.confirmation;
    expect(confirmation?.token).toBeTruthy();
    // The mock asks for the typed name for destructive statements only; the shared commit reads this flag.
    if (confirmation) confirmation.requireTypedName = true;
    expect((await editing.commit()).status).toBe('cancelled');
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ origin: 'grid', requireTypedName: true }));
    expect(editing.edits.pending.value).toBe(1);
    confirm.mockResolvedValue(true);
    await editing.review.start();
    expect((await editing.commit()).status).toBe('applied');
    expect(editing.edits.pending.value).toBe(0);
    expect(editing.source.value.getRow(0)?.[1]).toBe('Prod name');
  });
});
