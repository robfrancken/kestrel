import type {
  CellValue,
  EditValue,
  ResultInfo,
  RowRange,
  SafeModeLevel,
  SuiteError,
  TableStructure,
} from '@suite/contracts';
import type { GridMenuItem, GridTarget } from '@suite/grid';
import { gridColumns } from '#app/shared/grid/result-row-source';
import { computed, markRaw, shallowRef, toRaw, type ComputedRef, type ShallowRef } from 'vue';

import {
  clipboardText,
  createBulkLoader,
  createEditCommit,
  createReview,
  disposeEditStore,
  editStoreFor,
  fetchRows,
  selectedRows as rowsOf,
  stagePaste,
  type CommitOutcome,
  type EditColumn,
  type EditStore,
  type EditTarget,
  type PastePlan,
  type ReviewController,
} from '#app/shared/edits';
import { fixAction, inspectRowItem, primeThroughApp, rowKey, type FixAction } from '#app/shared/through-app';
import type { FeatureContext } from '#app/shell/types';
import { formatCount } from '../composables/display';
import type { ResultView } from '../composables/result-view';
import { createPatchedSource, type PatchedSource } from './patched-source';

// Editing a query result in place (WP 3.1, SQL-15, SAFE-5). The core decides whether a result maps to one table
// with its key (`ResultInfo.editable`); here an editable, complete result's grid events go into the staged-edit
// store (shared/edits, as in the table browser), review shows edits.preview's SQL and commit sends it with the
// preview's token. Result columns map to table columns through `source.column`, so aliases still edit their column.
// Edits commit on the connection's `browse` session, never the tab's: while the tab's own transaction is open they
// would land outside it (or, on SQLite, wait on its lock), so editing is off until it ends (hunt 8 D1).
// After a commit the rows the database returned are laid over the result (patched-source.ts). Database 1.x §4.1: two
// or more selected rows publish `ActiveRow.bulk` for row detail, and "Paste as new rows" opens the shared mapping
// preview (both through shared/edits, as in the table browser).

/** Why a result can't be edited right now, or null when it can. */
export type EditHint = NonNullable<ResultInfo['notEditableReason']> | 'streaming' | 'transaction';

export function editHint(
  info: ResultInfo,
  complete: boolean,
  level: SafeModeLevel | null,
  transactionOpen: boolean,
): EditHint | null {
  if (level === 'readOnly') return 'readOnly';
  if (!info.editable) return info.notEditableReason ?? 'unknownSource';
  if (transactionOpen) return 'transaction';
  if (!complete) return 'streaming';
  return null;
}

/** The one table every column comes from, for Copy as SQL INSERT; null for anything else. */
export function sourceTableName(info: ResultInfo): string | null {
  const tables = new Set(
    info.columns.map((c) => (c.source ? JSON.stringify([c.source.schema, c.source.table]) : '')),
  );
  const first = info.columns[0]?.source;
  return tables.size === 1 && first && !tables.has('') ? first.table : null;
}

export interface Selection {
  ranges: RowRange[];
  active: { row: number; column: string } | null;
}

export interface ResultEditing {
  readonly tabId: string;
  readonly resultId: string;
  readonly edits: EditStore;
  /** The rows the grid shows: the view's rows with committed changes laid over them. */
  readonly source: ComputedRef<PatchedSource>;
  readonly hint: ComputedRef<EditHint | null>;
  readonly canEdit: ComputedRef<boolean>;
  /** Sort and filter would renumber the rows staged edits point at, or drop the committed rows: not allowed. */
  readonly locksView: ComputedRef<boolean>;
  readonly review: ReviewController;
  /** "Fix this through the app" beside Review (workflow #4), while edits are staged; null leaves it out. */
  readonly fix: ComputedRef<FixAction | null>;
  readonly selection: ShallowRef<Selection>;
  /** The clipboard text while "Paste as new rows" shows its preview; the result's tab shows it. */
  readonly pastePrompt: ShallowRef<string | null>;
  target(): EditTarget;
  onEdit(event: { row: number; column: string; value: EditValue }): void;
  onSetNull(event: { cells: { row: number; column: string }[] }): void;
  onInsertRow(event: { after: number | null }): void;
  onDeleteRows(event: { rows: number[] }): Promise<void>;
  onPaste(event: { anchor: { row: number; column: string }; matrix: string[][] }): Promise<void>;
  onSelection(event: Selection): void;
  /** Mod+Z / Mod+Shift+Z (and Ctrl+Y off macOS) in the grid; true when handled. */
  onKeydown(event: KeyboardEvent): boolean;
  addRow(): number | null;
  deleteSelected(): Promise<void>;
  /**
   * The grid's context menu items: Open this row as a model for a result of one table with its key, and for an editable
   * result Edit N rows… and Paste as new rows….
   */
  contextMenu(target: GridTarget): GridMenuItem[];
  /** Reads the clipboard and opens the paste-as-new-rows preview (database 1.x §4.1, DATA-15). */
  pasteAsNewRows(): Promise<void>;
  /** Stages the preview's rows as inserts (one undo step) and closes it. */
  addPastedRows(plan: Extract<PastePlan, { status: 'ready' }>): void;
  /** Commits the reviewed changes and lays the returned rows over the result. */
  commit(): Promise<CommitOutcome>;
  discard(): void;
  /** The edit bar's Discard: asks, naming how many changes go, then discards (UI clarity audit item 15). */
  confirmDiscard(): Promise<void>;
  publishActiveRow(): void;
  dispose(): void;
}

const controllers = new Map<string, ResultEditing>();

/** The editing controller of a result, if one was created. */
export const findResultEditing = (resultId: string): ResultEditing | undefined => controllers.get(resultId);

/** A tab's results with staged edits. */
export const pendingResults = (tabId: string): ResultEditing[] =>
  [...controllers.values()].filter((c) => c.tabId === tabId && c.edits.pending.value > 0);

export const hasPendingEdits = (tabId: string | null): boolean =>
  tabId !== null && pendingResults(tabId).length > 0;

/** Forgets a result's controller and staged edits (the result closed). */
export function disposeResultEditing(resultId: string): void {
  controllers.get(resultId)?.dispose();
}

/** Forgets every controller (the feature is torn down). */
export function disposeAllResultEditing(): void {
  for (const controller of [...controllers.values()]) controller.dispose();
}

/** The result's controller, created on first use. `transactionOpen` reads whether the tab's transaction is open. */
export function useResultEditing(
  ctx: FeatureContext,
  tabId: string,
  view: ResultView,
  transactionOpen: () => boolean,
): ResultEditing {
  const resultId = view.entry.info.resultId;
  let editing = controllers.get(resultId);
  if (!editing) {
    editing = createResultEditing(ctx, tabId, view, transactionOpen);
    controllers.set(resultId, editing);
  }
  return editing;
}

function createResultEditing(
  ctx: FeatureContext,
  tabId: string,
  view: ResultView,
  transactionOpen: () => boolean,
): ResultEditing {
  const entry = view.entry;
  const resultId = entry.info.resultId;
  const info = (): ResultInfo => entry.info;
  /** `<key>One` or `<key>Many`, with the count. */
  const counted = (key: string, count: number): string =>
    ctx.i18n.t(`${key}${count === 1 ? 'One' : 'Many'}`, { count });
  const structure = shallowRef<TableStructure | null>(null);
  const selection = shallowRef<Selection>({ ranges: [], active: null });
  const pastePrompt = shallowRef<string | null>(null);
  const loadBulk = createBulkLoader();

  let current: { base: unknown; patched: PatchedSource } | null = null;
  const source = computed(() => {
    const base = view.source.value;
    if (current?.base !== base) current = { base, patched: markRaw(createPatchedSource(base)) };
    return current.patched;
  });

  const hint = computed(() =>
    editHint(info(), view.complete.value, ctx.context.get('safety.level'), transactionOpen()),
  );
  const canEdit = computed(() => hint.value === null);

  const columns = computed<EditColumn[]>(() => {
    const result = view.info.value;
    const defs = new Map((structure.value?.columns ?? []).map((c) => [c.name, c]));
    const seen = new Set<string>();
    return gridColumns(result).map((column, i) => {
      const meta = result.columns[i];
      const name = meta?.source?.column ?? column.name;
      // A table column shown twice is edited through its first occurrence only.
      const first = meta?.source !== null && meta?.source !== undefined && !seen.has(name);
      seen.add(name);
      const def = defs.get(name);
      return {
        key: column.key,
        name,
        kind: column.kind,
        typeName: column.typeName,
        nullable: def ? def.nullable : (column.nullable ?? null),
        editable: first && (def ? def.generated === null : true),
        hasDefault: def ? def.default !== null || def.identity !== null : false,
        autoIncrement: def?.autoIncrement ?? false,
        enumValues: def?.enumValues ?? null,
      };
    });
  });

  const edits = editStoreFor(`result:${resultId}`, {
    columns: () => columns.value,
    rowCount: () => source.value.rowCount.value,
    row: (index) => source.value.getRow(index),
  });

  function target(): EditTarget {
    const editable = info().editable;
    if (!editable) throw new Error(`Result ${resultId} is not editable`);
    const byResultName = new Map(info().columns.map((c) => [c.name, c.source?.column ?? c.name]));
    return { ref: editable.table, keyColumns: editable.keyColumns.map((k) => byResultName.get(k) ?? k) };
  }

  const review = createReview(createEditCommit({ core: ctx.core, services: ctx.services }, edits, target));
  const fix = computed(() =>
    edits.pending.value > 0 && info().editable ? fixAction(ctx, edits, target) : null,
  );

  // Defaults, NOT NULL and generated columns come from the table's structure, once, when the result can be edited.
  const editable = info().editable;
  if (editable) primeThroughApp(ctx, editable.table.connectionId);
  if (editable)
    void ctx.core.schema
      .table({ ref: toRaw(editable.table) })
      .then((loaded) => {
        structure.value = loaded;
        // Bulk edit's unique columns come from it.
        controller.publishActiveRow();
      })
      .catch(() => undefined);

  const editableColumn = (key: string): boolean =>
    columns.value.find((c) => c.key === key)?.editable !== false;

  /** Fetches the source rows among `rows` (the store reads a row's original values when it first changes). */
  async function fetched(rows: number[]): Promise<void> {
    await fetchRows(source.value, rows);
  }

  function after<T>(result: T): T {
    controller.publishActiveRow();
    return result;
  }

  function selectedRows(): number[] {
    return rowsOf(selection.value.ranges, selection.value.active).rows;
  }

  /** A row of the result, in column order, from the values the database returned (table column names). */
  function rowFrom(values: Record<string, CellValue>, base: readonly CellValue[] | undefined): CellValue[] {
    return columns.value.map((column, i) =>
      Object.hasOwn(values, column.name) ? (values[column.name] ?? null) : (base?.[i] ?? null),
    );
  }

  const controller: ResultEditing = {
    tabId,
    resultId,
    edits,
    source,
    hint,
    canEdit,
    locksView: computed(() => edits.pending.value > 0 || source.value.patched.value),
    review,
    fix,
    selection,
    pastePrompt,
    target,
    onEdit({ row, column, value }) {
      if (!canEdit.value || !editableColumn(column)) return;
      after(edits.edit(row, column, value));
    },
    onSetNull({ cells }) {
      if (!canEdit.value) return;
      after(edits.setNull(cells.filter((c) => editableColumn(c.column))));
    },
    onInsertRow() {
      controller.addRow();
    },
    async onDeleteRows({ rows }) {
      if (!canEdit.value) return;
      await fetched(rows);
      after(edits.deleteRows(rows));
    },
    async onPaste({ anchor, matrix }) {
      if (!canEdit.value) return;
      await fetched(matrix.map((_, i) => anchor.row + i));
      const order = columns.value.map((c) => c.key);
      const { errors } = edits.paste(anchor, matrix, order);
      if (errors.length > 0)
        ctx.toasts.show({ kind: 'warning', title: counted('query.edits.pasteSkipped', errors.length) });
      controller.publishActiveRow();
    },
    onSelection(event) {
      selection.value = {
        ranges: event.ranges.map((r) => ({ ...r })),
        active: event.active ? { ...event.active } : null,
      };
      controller.publishActiveRow();
    },
    onKeydown(event) {
      const mac = ctx.platform.platform === 'darwin';
      const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!mod || event.altKey) return false;
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) after(edits.undo());
      else if ((key === 'z' && event.shiftKey) || (!mac && key === 'y' && !event.shiftKey))
        after(edits.redo());
      else return false;
      event.preventDefault();
      event.stopPropagation();
      return true;
    },
    addRow() {
      if (!canEdit.value) return null;
      return after(edits.insert());
    },
    async deleteSelected() {
      await controller.onDeleteRows({ rows: selectedRows() });
    },
    contextMenu(gridTarget) {
      const items: GridMenuItem[] = [];
      // Workflow #3: a row of one table, with its key, through the Project's Laravel app.
      const table = info().editable?.table;
      const row = gridTarget.kind === 'cell' || gridTarget.kind === 'gutter' ? gridTarget.row : null;
      const inspect =
        table && row !== null ? inspectRowItem(ctx, table, rowKey(edits, row, target().keyColumns)) : null;
      if (inspect) items.push(inspect);
      if (!canEdit.value) return items;
      if (inspect) items.push({ type: 'separator' });
      const { total } = rowsOf(selection.value.ranges, selection.value.active);
      if (
        (gridTarget.kind === 'cell' || gridTarget.kind === 'gutter') &&
        total > 1 &&
        ctx.commands.exists('rowDetail.show')
      )
        items.push({
          type: 'item',
          id: 'row.bulkEdit',
          label: ctx.i18n.t('query.result.menu.bulkEdit', { count: formatCount(total) }),
          run: () => void ctx.commands.execute('rowDetail.show').catch(() => undefined),
        });
      items.push({
        type: 'item',
        id: 'row.pasteAsNewRows',
        label: ctx.i18n.t('query.result.menu.pasteAsNewRows'),
        run: () => void controller.pasteAsNewRows(),
      });
      return items;
    },
    async pasteAsNewRows() {
      if (!canEdit.value) return;
      const text = await clipboardText(ctx.platform.clipboard, () =>
        ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('query.pasteRows.clipboardFailed') }),
      );
      if (text !== null && canEdit.value) pastePrompt.value = text;
    },
    addPastedRows(plan) {
      pastePrompt.value = null;
      if (canEdit.value) after(stagePaste(edits, plan));
    },
    async commit() {
      // Edits staged before the transaction opened stay staged until it ends.
      if (hint.value === 'transaction') {
        const error: SuiteError = {
          code: 'NOT_EDITABLE',
          message: ctx.i18n.t('query.edits.transactionOpen'),
          hint: ctx.i18n.t('query.edits.transactionOpenHint'),
          retryable: false,
        };
        review.error.value = error;
        return { status: 'failed', error };
      }
      // The rows as they were, before the store forgets them.
      const before = edits.snapshot().originals;
      const outcome = await review.commit();
      if (outcome.status !== 'applied') return outcome;
      source.value.apply({
        updated: outcome.updated.map(({ row, values }) => ({
          row,
          values: rowFrom(values, before.get(row)),
        })),
        deleted: outcome.deleted,
        inserted: outcome.inserted.map(({ key, values }) => rowFrom({ ...values, ...key }, undefined)),
      });
      const count = outcome.updated.length + outcome.inserted.length + outcome.deleted.length;
      ctx.toasts.show({ kind: 'success', title: counted('query.edits.committed', count) });
      controller.publishActiveRow();
      return outcome;
    },
    discard() {
      edits.discard();
      review.close();
      controller.publishActiveRow();
    },
    async confirmDiscard() {
      const count = edits.pending.value;
      const ok = await ctx.dialogs.confirm({
        title: ctx.i18n.t('query.edits.discardTitle', { count }),
        message: ctx.i18n.t('query.edits.discardMessage'),
        confirmLabel: ctx.i18n.t('query.edits.discard', { count }),
        destructive: true,
      });
      if (ok) controller.discard();
    },
    publishActiveRow() {
      const service = ctx.services.get('activeRow');
      const active = selection.value.active;
      // Several rows: their unfetched rows are fetched first (the active row among them), then this runs again.
      const bulk = active
        ? loadBulk({
            store: edits,
            source: source.value,
            selected: rowsOf(selection.value.ranges, active),
            structure: structure.value,
            keyColumns: info().editable ? target().keyColumns : [],
            canEdit: () => canEdit.value,
            loaded: () => controller.publishActiveRow(),
          })
        : undefined;
      const values = active ? edits.rowValues(active.row) : undefined;
      if (!active || !values) {
        if (service.get()?.resultId === resultId) service.set(null);
        return;
      }
      const rowIndex = active.row;
      // The stored rows are the shown view's: the result itself, or the one a sort or filter derived from it.
      const stored = source.value.storedRow(rowIndex);
      service.set({
        source: 'result',
        tabId,
        resultId,
        columns: source.value.columns.value,
        rowIndex,
        values,
        editable: canEdit.value && !edits.state.value.deleted.has(rowIndex),
        stored: stored === null ? null : { resultId: view.info.value.resultId, row: stored },
        setValue: (columnKey, value) => controller.onEdit({ row: rowIndex, column: columnKey, value }),
        ...(bulk ? { bulk } : {}),
      });
    },
    dispose() {
      controllers.delete(resultId);
      disposeEditStore(`result:${resultId}`);
      const service = ctx.services.get('activeRow');
      if (service.get()?.resultId === resultId) service.set(null);
    },
  };
  return controller;
}
