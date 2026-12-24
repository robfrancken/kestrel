import type { RowRange } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { byTestId, type TestApp } from '#app/shell/__tests__/harness';
import {
  CONNECTION_IDS,
  mountQuery,
  settle,
  until,
  waitFor,
} from '#app/applets/database/features/query/__tests__/helpers';
import type { ActiveRow } from '#app/shell/types';
import { findResultEditing, type ResultEditing } from '../use-result-editing';
import { emitFromGrid, runResult } from './helpers';
import { inert, reasonOf } from '#app/shell/__tests__/tooltip';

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
    // The row detail reads the stored result where the active row says: nowhere for an inserted row.
    const select = async (row: number): Promise<void> => {
      emitFromGrid(resultId, 'selection-change', {
        ranges: [{ rowStart: row, rowEnd: row + 1, colStart: 0, colEnd: 1 }],
        active: { row, column: 'code' },
      });
      await settle();
    };
    await select(count - 1);
    expect(app.shell.services.get('activeRow').get()).toMatchObject({ rowIndex: count - 1, stored: null });
    await select(0);
    // The first row shown is the stored result's second: the first was deleted.
    expect(app.shell.services.get('activeRow').get()).toMatchObject({
      rowIndex: 0,
      stored: { resultId, row: 1 },
    });
  });

  // The stored result never changes: after a delete, the rows below it are shown one place up. Row detail (through
  // the active row's `stored`) and Copy read the stored result at the rows that hold the shown values.
  describe('after a delete, reading the stored result', () => {
    const tsv = (row: readonly unknown[] | undefined): string => (row ?? []).join('\t');
    const range = (rowStart: number, rowEnd: number) => ({ rowStart, rowEnd, colStart: 0, colEnd: 2 });

    async function deleteAndCommit(editing: ResultEditing, rows: number[]): Promise<void> {
      await editing.onDeleteRows({ rows });
      await editing.review.start();
      await editing.commit();
      await until(() => editing.edits.pending.value === 0);
      await settle();
    }

    async function select(target: TestApp, resultId: string, row: number): Promise<ActiveRow | null> {
      emitFromGrid(resultId, 'selection-change', {
        ranges: [range(row, row + 1)],
        active: { row, column: 'code' },
      });
      await settle();
      return target.shell.services.get('activeRow').get();
    }

    /** What Copy as TSV puts on the clipboard (null when it refuses), and the toast it shows. */
    async function copy(
      target: TestApp,
      resultId: string,
      ranges: RowRange[],
    ): Promise<{ text: string | null; toast: unknown }> {
      const writeText = vi
        .spyOn(target.shell.platform.clipboard, 'writeText')
        .mockClear()
        .mockResolvedValue();
      const toasts = vi.spyOn(target.shell.toasts, 'show').mockClear();
      emitFromGrid(resultId, 'copy', { ranges, format: 'tsv', includeHeaders: false });
      await until(() => writeText.mock.calls.length > 0 || toasts.mock.calls.length > 0);
      return { text: writeText.mock.calls[0]?.[0] ?? null, toast: toasts.mock.calls[0]?.[0] };
    }
    const copied = async (target: TestApp, resultId: string, ranges: RowRange[]): Promise<string | null> =>
      (await copy(target, resultId, ranges)).text;

    it('reads stored row 3 for the row shown at 2 once row 2 is deleted', async () => {
      app = await mountQuery();
      const { resultId, editing } = await runResult(app, 'SELECT * FROM countries LIMIT 5');
      const before = [0, 1, 2, 3, 4].map((i) => editing.source.value.getRow(i));
      await deleteAndCommit(editing, [2]);
      const active = await select(app, resultId, 2);
      expect(active).toMatchObject({ rowIndex: 2, stored: { resultId, row: 3 }, values: before[3] });
      expect(await copied(app, resultId, [range(2, 3)])).toBe(tsv(before[3]));
      expect(await copied(app, resultId, [range(1, 3)])).toBe([tsv(before[1]), tsv(before[3])].join('\n'));
    });

    it('reads past several deleted rows', async () => {
      app = await mountQuery();
      const { resultId, editing } = await runResult(app, 'SELECT * FROM countries LIMIT 5');
      const before = [0, 1, 2, 3, 4].map((i) => editing.source.value.getRow(i));
      await deleteAndCommit(editing, [0, 2, 3]);
      expect(await select(app, resultId, 1)).toMatchObject({
        stored: { resultId, row: 4 },
        values: before[4],
      });
      expect(await copied(app, resultId, [range(0, 2)])).toBe([tsv(before[1]), tsv(before[4])].join('\n'));
    });

    it('reads past a deleted row after an insert, and refuses to copy the inserted row', async () => {
      app = await mountQuery();
      const { resultId, editing } = await runResult(app, 'SELECT * FROM countries LIMIT 5');
      const before = [0, 1, 2, 3, 4].map((i) => editing.source.value.getRow(i));
      const added = editing.addRow();
      if (added === null) throw new Error('could not add a row');
      editing.onEdit({ row: added, column: 'code', value: 'ZZ' });
      editing.onEdit({ row: added, column: 'name', value: 'Zedland' });
      await editing.review.start();
      await editing.commit();
      await until(() => editing.edits.pending.value === 0);
      await deleteAndCommit(editing, [2]);
      expect(await select(app, resultId, 2)).toMatchObject({ stored: { resultId, row: 3 } });
      expect(await select(app, resultId, 4)).toMatchObject({ stored: null, values: ['ZZ', 'Zedland'] });
      expect(await copied(app, resultId, [range(3, 4)])).toBe(tsv(before[4]));
      // The inserted row has no stored row: Copy says to run the query again instead of copying other values.
      expect(await copy(app, resultId, [range(3, 5)])).toMatchObject({
        text: null,
        toast: { kind: 'error', reason: 'Run the query again to copy these rows.' },
      });
    });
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

  // Hunt 8 D1 and F10: a result edit saves on the connection's own session, outside the tab's transaction (a SQLite
  // save then waits on the tab's own lock). While the transaction is open, editing is off, with the reason shown.
  it('turns editing off, with the reason, while the tab’s transaction is open', async () => {
    app = await mountQuery();
    const { resultId, editing } = await runResult(app, 'BEGIN; SELECT * FROM countries');
    expect(editing.hint.value).toBe('transaction');
    expect(editing.canEdit.value).toBe(false);
    expect(text(`query.result.${resultId}.notEditable`)).toContain('transaction open');
    expect(byTestId(`query.result.${resultId}.edits.bar`)).toBeNull();
    editing.onEdit({ row: 0, column: 'name', value: 'inside' });
    expect(editing.edits.pending.value).toBe(0);
  });

  it('refuses to save edits staged before the transaction opened, keeping them, until it ends', async () => {
    app = await mountQuery();
    const { tab, editing } = await runResult(app, 'SELECT * FROM countries');
    editing.onEdit({ row: 0, column: 'name', value: 'staged' });
    const state = tab.session.value;
    if (!state) throw new Error('no session state');
    tab.session.value = { ...state, transaction: 'active' };
    await editing.review.start();
    // Refused before it reaches the core, which would save it on its own session.
    await expect(editing.commit()).resolves.toMatchObject({
      status: 'failed',
      error: { code: 'NOT_EDITABLE' },
    });
    expect(editing.review.error.value?.hint).toMatch(/commit or roll back/i);
    expect(editing.edits.pending.value).toBe(1);
    tab.session.value = { ...state, transaction: 'idle' };
    expect(editing.hint.value).toBeNull();
    await editing.review.start();
    await expect(editing.commit()).resolves.toMatchObject({ status: 'applied' });
    expect(editing.source.value.getRow(0)?.[1]).toBe('staged');
  });

  it('discards staged edits', async () => {
    app = await mountQuery();
    const { resultId, editing } = await runResult(app, 'SELECT * FROM countries');
    const original = editing.source.value.getRow(0);
    editing.onEdit({ row: 0, column: 'name', value: 'gone' });
    await settle();
    const confirm = vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValueOnce(false);
    expect(byTestId(`query.result.${resultId}.edits.discard`)?.textContent?.trim()).toBe('Undo 1 change');
    await click(`query.result.${resultId}.edits.discard`);
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: 'Undo 1 change' }));
    expect(editing.edits.pending.value).toBe(1);
    confirm.mockResolvedValueOnce(true);
    await click(`query.result.${resultId}.edits.discard`);
    expect(editing.edits.pending.value).toBe(0);
    expect(editing.edits.rowValues(0)).toEqual(original);
  });

  it('says why Delete selected rows is disabled, and drops the reason once rows are selected', async () => {
    app = await mountQuery();
    const { resultId } = await runResult(app, 'SELECT * FROM countries');
    const id = `query.result.${resultId}.edits.delete`;
    const reason = (): string | null => reasonOf(id);
    await waitFor(id);
    expect(reason()).toBe('Select the rows to delete first');
    expect(inert(id)).toBe(true);
    emitFromGrid(resultId, 'selection-change', {
      ranges: [{ rowStart: 0, rowEnd: 1, colStart: 0, colEnd: 1 }],
      active: { row: 0, column: 'code' },
    });
    await until(() => reason() === null);
    expect(inert(id)).toBe(false);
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

  it('asks the same before the window closes or the app quits (hunt 5 F11, F12)', async () => {
    app = await mountQuery();
    const { tab, editing } = await runResult(app, 'SELECT * FROM countries');
    editing.onEdit({ row: 0, column: 'name', value: 'pending' });
    const closing = async (reason: 'window' | 'quit') =>
      (await app!.shell.registry.tabTypes.get('query')?.closing?.(
        app!.shell.workspace.tabs.find((t) => t.id === tab.id)!,
        reason,
      )) ?? null;
    const kept = (await closing('quit'))!();
    await waitFor('query.edits.pending');
    // Hunt 5 F13: the question opens on Cancel, so Enter never discards.
    await until(() => document.activeElement?.getAttribute('data-testid') === 'query.edits.pending.cancel');
    await click('query.edits.pending.cancel');
    expect(await kept).toBe(false);
    const dropped = (await closing('window'))!();
    await click('query.edits.pending.discard');
    // Its text is saved nowhere either.
    await click('query.file.saveChanges.discard');
    expect(await dropped).toBe(true);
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
