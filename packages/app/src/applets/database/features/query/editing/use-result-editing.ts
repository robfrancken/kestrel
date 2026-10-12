import type {
  CellValue,
  EditValue,
  ResultInfo,
  RowRange,
  SafeModeLevel,
  TableStructure,
} from '@suite/contracts';
import { gridColumns } from '../../../../../shared/grid/result-row-source';
import { computed, markRaw, shallowRef, toRaw, type ComputedRef, type ShallowRef } from 'vue';

import {
  createEditCommit,
  createReview,
  disposeEditStore,
  editStoreFor,
  type CommitOutcome,
  type EditColumn,
  type EditStore,
  type EditTarget,
  type ReviewController,
} from '../../../../../shared/edits';
import type { FeatureContext } from '../../../../../shell/types';
import type { ResultView } from '../composables/result-view';
import { createPatchedSource, type PatchedSource } from './patched-source';

// Editing a query result in place (WP 3.1, SQL-15, SAFE-5). The core decides whether a result maps to one table
// with its key (`ResultInfo.editable`); here an editable, complete result's grid events go into the staged-edit
// store (shared/edits, as in the table browser), review shows edits.preview's SQL and commit sends it with the
// preview's token. Result columns map to table columns through `source.column`, so aliases still edit their column.
// After a commit the rows the database returned are laid over the result (patched-source.ts).

/** Why a result can't be edited right now, or null when it can. */
export type EditHint = NonNullable<ResultInfo['notEditableReason']> | 'streaming';

export function editHint(info: ResultInfo, complete: boolean, level: SafeModeLevel | null): EditHint | null {
  if (level === 'readOnly') return 'readOnly';
  if (!info.editable) return info.notEditableReason ?? 'unknownSource';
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
  readonly selection: ShallowRef<Selection>;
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
  /** Commits the reviewed changes and lays the returned rows over the result. */
  commit(): Promise<CommitOutcome>;
  discard(): void;
  publishActiveRow(): void;
  dispose(): void;
}

const MAX_SELECTED_ROWS = 10_000;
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

/** The result's controller, created on first use. */
export function useResultEditing(ctx: FeatureContext, tabId: string, view: ResultView): ResultEditing {
  const resultId = view.entry.info.resultId;
  let editing = controllers.get(resultId);
  if (!editing) {
    editing = createResultEditing(ctx, tabId, view);
    controllers.set(resultId, editing);
  }
  return editing;
}

function createResultEditing(ctx: FeatureContext, tabId: string, view: ResultView): ResultEditing {
  const entry = view.entry;
  const resultId = entry.info.resultId;
  const info = (): ResultInfo => entry.info;
  /** `<key>One` or `<key>Many`, with the count. */
  const counted = (key: string, count: number): string =>
    ctx.i18n.t(`${key}${count === 1 ? 'One' : 'Many'}`, { count });
  const structure = shallowRef<TableStructure | null>(null);
  const selection = shallowRef<Selection>({ ranges: [], active: null });

  let current: { base: unknown; patched: PatchedSource } | null = null;
  const source = computed(() => {
    const base = view.source.value;
    if (current?.base !== base) current = { base, patched: markRaw(createPatchedSource(base)) };
    return current.patched;
  });

  const hint = computed(() => editHint(info(), view.complete.value, ctx.context.get('safety.level')));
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

  // Defaults, NOT NULL and generated columns come from the table's structure, once, when the result can be edited.
  const editable = info().editable;
  if (editable)
    void ctx.core.schema
      .table({ ref: toRaw(editable.table) })
      .then((loaded) => (structure.value = loaded))
      .catch(() => undefined);

  const editableColumn = (key: string): boolean =>
    columns.value.find((c) => c.key === key)?.editable !== false;

  /** Fetches the source rows among `rows` (the store reads a row's original values when it first changes). */
  async function fetched(rows: number[]): Promise<void> {
    const inSource = rows.filter((row) => row < source.value.rowCount.value);
    if (inSource.length === 0) return;
    await source.value.ensureRange(Math.min(...inSource), Math.max(...inSource) + 1);
  }

  function after<T>(result: T): T {
    controller.publishActiveRow();
    return result;
  }

  function selectedRows(): number[] {
    const rows = new Set<number>();
    for (const range of selection.value.ranges)
      for (let row = range.rowStart; row < range.rowEnd && rows.size < MAX_SELECTED_ROWS; row++)
        rows.add(row);
    if (rows.size === 0 && selection.value.active) rows.add(selection.value.active.row);
    return [...rows].sort((a, b) => a - b);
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
    selection,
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
    async commit() {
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
    publishActiveRow() {
      const service = ctx.services.get('activeRow');
      const active = selection.value.active;
      const values = active ? edits.rowValues(active.row) : undefined;
      if (!active || !values) {
        if (service.get()?.resultId === resultId) service.set(null);
        return;
      }
      const rowIndex = active.row;
      service.set({
        source: 'result',
        tabId,
        resultId,
        columns: source.value.columns.value,
        rowIndex,
        values,
        editable: canEdit.value && !edits.state.value.deleted.has(rowIndex),
        setValue: (columnKey, value) => controller.onEdit({ row: rowIndex, column: columnKey, value }),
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
