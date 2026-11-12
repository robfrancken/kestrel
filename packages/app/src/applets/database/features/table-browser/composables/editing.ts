import type { CellValue, EditValue, FilterOperator, RowRange } from '@suite/contracts';
import type { GridColumn, GridMenuItem, GridTarget } from '@suite/grid';
import { shallowRef, type ShallowRef } from 'vue';

import {
  clipboardText,
  createBulkLoader,
  displayOrder,
  fetchRows,
  selectedRows as rowsOf,
  stagePaste,
  visibleEditColumns,
  type EditColumn,
  type PastePlan,
} from '#app/shared/edits';
import { referencedRowTarget } from '#app/shared/foreign-keys';
import { inspectRowItem, primeThroughApp, rowKey } from '#app/shared/through-app';
import type { FeatureContext } from '#app/shell/types';
import type { TableTabController } from '../stores/table-tabs';
import { plain } from '../types';
import { mapRanges } from './copy';
import { formatCount } from './format';

// The grid's events for a table tab (WP 2.2 items 6–10): edits go into the staged-edit store when the table can
// be edited; the selection feeds duplicate, delete and the active row (with bulk edit for several rows, database 1.x
// §4.1); copy goes through results.copy; foreign keys open the referenced row; "Paste as new rows" opens the mapping
// preview (§4.1); the context menu adds quick filters, Referenced by (§3.1), Edit N rows…, Paste as new rows… and
// every feature's `gridContext` items.

export type CopyFormat = 'tsv' | 'csv' | 'json' | 'markdown' | 'sqlInsert';

export interface Selection {
  ranges: RowRange[];
  active: { row: number; column: string } | null;
}

export interface TableEditing {
  readonly selection: ShallowRef<Selection>;
  onEdit(event: { row: number; column: string; value: EditValue }): void;
  /** Stages several cells of one row as one undo step (a foreign-key pick). */
  setValues(row: number, values: Record<string, EditValue>): void;
  onSetNull(event: { cells: { row: number; column: string }[] }): void;
  onInsertRow(event: { after: number | null }): void;
  onDeleteRows(event: { rows: number[] }): Promise<void>;
  onPaste(event: { anchor: { row: number; column: string }; matrix: string[][] }): Promise<void>;
  onSelection(event: Selection): void;
  onCopy(event: { ranges: RowRange[]; format: CopyFormat; includeHeaders: boolean }): Promise<void>;
  onFollowFk(event: { row: number; column: string }): Promise<void>;
  contextMenu(target: GridTarget): GridMenuItem[];
  /** Rows the selection touches. */
  selectedRows(): number[];
  /** Reads the clipboard and opens the paste-as-new-rows preview (database 1.x §4.1, DATA-15). */
  pasteAsNewRows(): Promise<void>;
  /** The grid's visible columns in display order, as the store's columns: what a paste maps onto. */
  visibleColumns(): EditColumn[];
  /** Stages the preview's rows as inserts (one undo step) and closes it. */
  addPastedRows(plan: Extract<PastePlan, { status: 'ready' }>): void;
  /** Closes the preview without staging anything. */
  cancelPaste(): void;
  addRow(): number | null;
  duplicateSelected(): Promise<void>;
  deleteSelected(): Promise<void>;
  undo(): void;
  redo(): void;
  /** Mod+Z / Mod+Shift+Z (and Ctrl+Y off macOS) while the grid has focus; true when handled. */
  onKeydown(event: KeyboardEvent): boolean;
  /** Publishes the active row to the shell's `activeRow` service (row detail). */
  publishActiveRow(): void;
}

export function createEditing(ctx: FeatureContext, controller: TableTabController): TableEditing {
  const selection = shallowRef<Selection>({ ranges: [], active: null });
  const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
  // Nothing is staged while a page loads: staged edits are indexes into the page that is about to be replaced.
  const canEdit = (): boolean => controller.notEditable.value === null && !controller.loading.value;
  // UI clarity: a disabled menu item can't show a tooltip, so its label carries the reason ("Delete row (views are
  // read-only)"). editBlocked() is why the row items are disabled, or null when they aren't (canEdit's terms).
  const editBlocked = (): string | null => {
    const reason = controller.notEditable.value ?? (controller.loading.value ? 'loading' : null);
    return reason === null ? null : t(`tableBrowser.menu.reason.${reason}`);
  };
  const because = (label: string, reason: string | null): string =>
    reason === null ? label : t('tableBrowser.menu.because', { label, reason });
  const baseColumns = (): GridColumn[] => controller.gridColumns.value;
  const viewColumns = (): GridColumn[] => controller.columns.view.value.columns;
  const editable = (key: string): boolean => baseColumns().find((c) => c.key === key)?.editable !== false;
  const loadBulk = createBulkLoader();
  primeThroughApp(ctx, controller.payload.value.ref.connectionId);

  function valueAt(row: number, key: string): CellValue {
    const index = baseColumns().findIndex((c) => c.key === key);
    return controller.edits.rowValues(row)?.[index] ?? null;
  }

  /** Fetches the source rows among `rows` (the store reads a row's original values when it first changes). */
  async function fetched(rows: number[]): Promise<void> {
    const source = controller.source.value;
    if (source) await fetchRows(source, rows);
  }

  function after<T>(result: T): T {
    editing.publishActiveRow();
    return result;
  }

  function pasteItem(): GridMenuItem {
    const blocked = editBlocked();
    return {
      type: 'item',
      id: 'row.pasteAsNewRows',
      label: because(t('tableBrowser.menu.pasteAsNewRows'), blocked),
      disabled: blocked !== null,
      run: () => void editing.pasteAsNewRows(),
    };
  }

  function quickFilter(column: string, operator: FilterOperator, value: CellValue): void {
    const name = baseColumns().find((c) => c.key === column)?.name ?? column;
    void controller.quickFilter(name, operator, operator === 'isNull' ? null : value);
  }

  function contributions(): GridMenuItem[] {
    const ref = controller.payload.value.ref;
    const context = {
      ...contextView(ctx),
      target: {
        ref,
        connectionId: ref.connectionId,
        tabId: controller.tabId,
        resultId: controller.result.value?.resultId,
      },
    };
    return contributionItems(ctx, 'gridContext', context);
  }

  const editing: TableEditing = {
    selection,
    onEdit({ row, column, value }) {
      if (!canEdit() || !editable(column)) return;
      after(controller.edits.edit(row, column, value));
    },
    setValues(row, values) {
      if (!canEdit()) return;
      const cells = Object.entries(values)
        .filter(([column]) => editable(column))
        .map(([column, value]) => ({ row, column, value }));
      if (cells.length > 0) after(controller.edits.editMany(cells));
    },
    onSetNull({ cells }) {
      if (!canEdit()) return;
      after(controller.edits.setNull(cells.filter((c) => editable(c.column))));
    },
    onInsertRow() {
      editing.addRow();
    },
    async onDeleteRows({ rows }) {
      if (!canEdit()) return;
      await fetched(rows);
      after(controller.edits.deleteRows(rows));
    },
    async onPaste({ anchor, matrix }) {
      if (!canEdit()) return;
      await fetched(matrix.map((_, i) => anchor.row + i));
      // The grid lays out pinned columns first; paste follows what is on screen.
      const { errors } = controller.edits.paste(anchor, matrix, displayOrder(viewColumns()));
      if (errors.length > 0)
        ctx.toasts.show({
          kind: 'warning',
          title: t(errors.length === 1 ? 'tableBrowser.paste.skippedOne' : 'tableBrowser.paste.skippedMany', {
            count: errors.length,
          }),
          description: errors
            .slice(0, 3)
            .map((e) =>
              t('tableBrowser.paste.error', {
                column: e.column,
                row: e.row + 1,
                reason: t(`tableBrowser.paste.${e.message}`),
              }),
            )
            .join('\n'),
        });
      editing.publishActiveRow();
    },
    onSelection(event) {
      selection.value = { ranges: plain(event.ranges), active: event.active ? { ...event.active } : null };
      ctx.context.set('grid.hasSelection', event.ranges.length > 0 || event.active !== null);
      editing.publishActiveRow();
    },
    async onCopy({ ranges, format, includeHeaders }) {
      const result = controller.result.value;
      if (!result) return;
      try {
        const { text } = await ctx.core.results.copy({
          resultId: result.resultId,
          ranges: mapRanges(ranges, controller.columns.view.value.map),
          format,
          includeHeaders,
          ...(format === 'sqlInsert' ? { tableName: controller.payload.value.ref.name } : {}),
        });
        await ctx.platform.clipboard.writeText(text);
      } catch (cause) {
        ctx.toasts.show({
          kind: 'error',
          title: t('tableBrowser.copy.failed'),
          description:
            cause instanceof Error
              ? cause.message
              : String((cause as { message?: unknown }).message ?? cause),
        });
      }
    },
    async onFollowFk({ row, column }) {
      const name = baseColumns().find((c) => c.key === column)?.name ?? column;
      const byName = new Map(baseColumns().map((c) => [c.name, c.key]));
      const target = referencedRowTarget(
        controller.payload.value.ref,
        controller.structure.value,
        name,
        (other) => valueAt(row, byName.get(other) ?? other),
        ctx.context.get('connection.capabilities')?.schemas ?? true,
      );
      if (!target) return;
      await ctx.commands.execute('tableBrowser.open', {
        ref: target.ref,
        filters: target.filters,
        newTab: true,
      });
    },
    contextMenu(target) {
      const items: GridMenuItem[] = [];
      if (target.kind === 'cell') {
        const column = baseColumns().find((c) => c.key === target.column);
        const value = valueAt(target.row, target.column);
        const name = column?.name ?? target.column;
        const filterable = !(
          typeof value === 'object' &&
          value !== null &&
          ['binary', 'large', 'bytes', 'array'].includes(value.$t)
        );
        const inserted = target.row >= (controller.source.value?.rowCount.value ?? 0);
        const filterBlocked = !filterable
          ? t('tableBrowser.menu.reason.notFilterable')
          : value === null
            ? t('tableBrowser.menu.reason.null')
            : inserted
              ? t('tableBrowser.menu.reason.inserted')
              : null;
        items.push(
          {
            type: 'item',
            id: 'filter.eq',
            label: because(t('tableBrowser.menu.filterEq', { column: name }), filterBlocked),
            disabled: filterBlocked !== null,
            run: () => quickFilter(target.column, 'eq', value),
          },
          {
            type: 'item',
            id: 'filter.neq',
            label: because(t('tableBrowser.menu.filterNeq', { column: name }), filterBlocked),
            disabled: filterBlocked !== null,
            run: () => quickFilter(target.column, 'neq', value),
          },
          {
            type: 'item',
            id: 'filter.isNull',
            label: t('tableBrowser.menu.filterIsNull', { column: name }),
            run: () => quickFilter(target.column, 'isNull', null),
          },
        );
      }
      if (target.kind === 'header')
        items.push({
          type: 'item',
          id: 'filter.column',
          label: t('tableBrowser.menu.filterColumn'),
          run: () =>
            controller.headerFilter(
              baseColumns().find((c) => c.key === target.column)?.name ?? target.column,
            ),
        });
      if (target.kind === 'cell' || target.kind === 'gutter') {
        const selected = rowsOf(selection.value.ranges, selection.value.active);
        const rows = selected.rows;
        const count = Math.max(rows.length, 1);
        const blocked = editBlocked();
        if (items.length > 0) items.push({ type: 'separator' });
        const referencedBy = controller.foreignKeys.menu(rows.length > 0 ? rows : [target.row]);
        if (referencedBy) items.push(referencedBy, { type: 'separator' });
        // Workflow #3: the row through the Project's Laravel app.
        const ref = controller.payload.value.ref;
        const inspect = inspectRowItem(
          ctx,
          ref,
          rowKey(controller.edits, target.row, controller.keyColumns.value ?? []),
        );
        if (inspect) items.push(inspect, { type: 'separator' });
        // Database 1.x §4.1: the row detail panel edits the selected rows together.
        if (selected.total > 1 && ctx.commands.exists('rowDetail.show'))
          items.push({
            type: 'item',
            id: 'row.bulkEdit',
            label: because(t('tableBrowser.menu.bulkEdit', { count: formatCount(selected.total) }), blocked),
            disabled: blocked !== null,
            run: () => void ctx.commands.execute('rowDetail.show').catch(() => undefined),
          });
        items.push(
          {
            type: 'item',
            id: 'row.duplicate',
            label: because(
              t(count === 1 ? 'tableBrowser.menu.duplicateOne' : 'tableBrowser.menu.duplicateMany', {
                count,
              }),
              blocked,
            ),
            disabled: blocked !== null,
            run: () => void editing.duplicateSelected(),
          },
          {
            type: 'item',
            id: 'row.delete',
            label: because(
              t(count === 1 ? 'tableBrowser.menu.deleteOne' : 'tableBrowser.menu.deleteMany', { count }),
              blocked,
            ),
            destructive: true,
            disabled: blocked !== null,
            run: () => void editing.deleteSelected(),
          },
          { type: 'separator' },
          pasteItem(),
        );
      }
      if (target.kind === 'empty') items.push(pasteItem());
      const extra = contributions();
      if (extra.length > 0) items.push({ type: 'separator' }, ...extra);
      return items;
    },
    selectedRows() {
      return rowsOf(selection.value.ranges, selection.value.active).rows;
    },
    async pasteAsNewRows() {
      if (!canEdit()) return;
      const text = await clipboardText(ctx.platform.clipboard, () =>
        ctx.toasts.show({ kind: 'error', title: t('tableBrowser.pasteRows.clipboardFailed') }),
      );
      if (text !== null && canEdit()) controller.pastePrompt.value = text;
    },
    visibleColumns: () => visibleEditColumns(controller.edits, viewColumns()),
    addPastedRows(plan) {
      controller.pastePrompt.value = null;
      if (canEdit()) after(stagePaste(controller.edits, plan));
    },
    cancelPaste() {
      controller.pastePrompt.value = null;
    },
    addRow() {
      if (!canEdit()) return null;
      return after(controller.edits.insert());
    },
    async duplicateSelected() {
      if (!canEdit()) return;
      const rows = editing.selectedRows();
      await fetched(rows);
      after(controller.edits.duplicate(rows));
    },
    async deleteSelected() {
      if (!canEdit()) return;
      const rows = editing.selectedRows();
      await fetched(rows);
      after(controller.edits.deleteRows(rows));
    },
    undo() {
      after(controller.edits.undo());
    },
    redo() {
      after(controller.edits.redo());
    },
    onKeydown(event) {
      const mac = ctx.platform.platform === 'darwin';
      const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!mod || event.altKey) return false;
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) editing.undo();
      else if ((key === 'z' && event.shiftKey) || (!mac && key === 'y' && !event.shiftKey)) editing.redo();
      else return false;
      event.preventDefault();
      event.stopPropagation();
      return true;
    },
    publishActiveRow() {
      const service = ctx.services.get('activeRow');
      const active = selection.value.active;
      const result = controller.result.value;
      if (!active || !result) {
        if (service.get()?.tabId === controller.tabId) service.set(null);
        return;
      }
      // Several rows: their unfetched rows are fetched first (the active row among them), then this runs again.
      const selected = rowsOf(selection.value.ranges, active);
      const source = controller.source.value;
      const bulk = source
        ? loadBulk({
            store: controller.edits,
            source,
            selected,
            structure: controller.structure.value,
            keyColumns: controller.keyColumns.value ?? [],
            canEdit,
            loaded: () => editing.publishActiveRow(),
          })
        : undefined;
      const values = controller.edits.rowValues(active.row);
      // Not fetched yet (a new page) or gone (an undone insert): show nothing rather than a stale row.
      if (!values) {
        if (service.get()?.tabId === controller.tabId) service.set(null);
        return;
      }
      const rowIndex = active.row;
      const fk = controller.foreignKeys;
      service.set({
        source: 'table',
        tabId: controller.tabId,
        resultId: result.resultId,
        columns: baseColumns(),
        rowIndex,
        values,
        editable: canEdit() && !controller.edits.state.value.deleted.has(rowIndex),
        setValue: (columnKey, value) => editing.onEdit({ row: rowIndex, column: columnKey, value }),
        setValues: (changes) => editing.setValues(rowIndex, changes),
        foreignKeyLookup: (columnKey) => fk.lookup(columnKey),
        // Row detail shows them for one selected row only.
        referencedBy: () => (selected.total > 1 ? [] : fk.rowReferences(rowIndex)),
        ...(bulk ? { bulk } : {}),
      });
    },
  };
  return editing;
}

/** The context keys as plain values, for menu `when` clauses. */
function contextView(ctx: FeatureContext): Record<string, unknown> {
  const keys = [
    'platform',
    'applet.id',
    'connection.id',
    'connection.engine',
    'connection.environment',
    'connection.state',
    'connection.capabilities',
    'safety.level',
    'tab.id',
    'tab.type',
    'focus',
    'grid.hasSelection',
    'grid.editable',
    'editor.hasSelection',
    'query.running',
  ] as const;
  return {
    ...Object.fromEntries(keys.map((key) => [key, ctx.context.get(key)])),
    commandExists: (id: string) => ctx.commands.exists(id),
  };
}

/** Registered contributions to a menu, as grid menu items (hidden when the command is missing or `when` says no). */
export function contributionItems(
  ctx: FeatureContext,
  menu: 'gridContext',
  context: Record<string, unknown>,
): GridMenuItem[] {
  return menuEntries(menu, context).flatMap((entry) =>
    ctx.commands.exists(entry.command)
      ? [
          {
            type: 'item' as const,
            id: `contribution.${entry.command}`,
            label: entry.label,
            run: () => void ctx.commands.execute(entry.command, entry.args).catch(() => undefined),
          },
        ]
      : [],
  );
}

/** Set by the tab component (it can reach the shell's registry), read when the menu opens. */
let menuSource: ((menu: 'gridContext', context: Record<string, unknown>) => MenuEntryView[]) | null = null;

export interface MenuEntryView {
  command: string;
  label: string;
  args: unknown;
}

export function setMenuSource(source: typeof menuSource): void {
  menuSource = source;
}

function menuEntries(menu: 'gridContext', context: Record<string, unknown>): MenuEntryView[] {
  return menuSource?.(menu, context) ?? [];
}
