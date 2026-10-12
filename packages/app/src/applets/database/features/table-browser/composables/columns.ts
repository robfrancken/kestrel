import type { CellValue, ObjectRef, ResultInfo, TableStructure } from '@suite/contracts';
import type { GridColumn, RowSource } from '@suite/grid';
import { computed, shallowRef, type ComputedRef, type ShallowRef } from 'vue';

import {
  applyLayout,
  createViewSource,
  emptyLayout,
  type ColumnLayout,
  type ColumnView,
} from '../../../../../shared/grid/column-layout';
import { gridColumns } from '../../../../../shared/grid/result-row-source';
import type { FeatureContext } from '../../../../../shell/types';
import { plain } from '../types';

// Column layouts (WP 2.2 item 5, DATA-5): order, widths, hidden and pinned columns, persisted per table in uiState
// under `tableBrowser.columns:<conn>:<db>.<schema>.<table>` (spec 02 §2.10), applied through shared/grid.

export { applyLayout, createViewSource, emptyLayout, type ColumnLayout, type ColumnView };

export const layoutKey = (ref: ObjectRef): string =>
  `tableBrowser.columns:${ref.connectionId}:${ref.database ?? ''}.${ref.schema ?? ''}.${ref.name}`;

/** The page's columns with what the structure knows: keys, foreign keys, enums, generated columns. */
export function decorateColumns(
  result: ResultInfo,
  structure: Pick<TableStructure, 'columns' | 'foreignKeys'> | null,
  editable: boolean,
): GridColumn[] {
  const defs = new Map((structure?.columns ?? []).map((c) => [c.name, c]));
  const singleFks = new Map(
    (structure?.foreignKeys ?? []).flatMap((fk) =>
      fk.columns.map((column, i) => [
        column,
        { schema: fk.referencedSchema, table: fk.referencedTable, column: fk.referencedColumns[i] ?? column },
      ]),
    ),
  );
  return gridColumns(result).map((column) => {
    const def = defs.get(column.name);
    return {
      ...column,
      typeName: def?.dataType ?? column.typeName,
      nullable: def ? def.nullable : column.nullable,
      isPrimaryKey: def?.isPrimaryKey ?? false,
      foreignKey: def?.foreignKey ?? singleFks.get(column.name) ?? null,
      enumValues: def?.enumValues ?? null,
      editable: editable && (def ? def.generated === null : true),
    };
  });
}

export interface ColumnsController {
  readonly layout: ShallowRef<ColumnLayout>;
  readonly view: ComputedRef<ColumnView>;
  /** The grid's source: the page's source in the user's column order. */
  readonly source: ComputedRef<RowSource | null>;
  load(): Promise<void>;
  onResize(event: { column: string; width: number }): void;
  onReorder(event: { order: string[] }): void;
  onVisibility(event: { hidden: string[] }): void;
  /** The grid's `column-pin`: the pinned columns, in order. */
  onPin(event: { pinned: string[] }): void;
  setHidden(column: string, hidden: boolean): void;
  setPinned(column: string, pinned: boolean): void;
  reset(): void;
}

export function createColumns(
  ctx: FeatureContext,
  ref: () => ObjectRef,
  base: () => GridColumn[],
  baseSource: () => RowSource | null,
): ColumnsController {
  const layout = shallowRef<ColumnLayout>(emptyLayout());
  const view = computed(() => applyLayout(base(), layout.value));
  const source = computed(() => {
    const page = baseSource();
    return page ? createViewSource(page, () => view.value) : null;
  });

  function save(next: ColumnLayout): void {
    layout.value = next;
    void ctx.core.uiState.set({ key: layoutKey(ref()), value: plain(next) }).catch(() => undefined);
  }

  const toggle = (list: string[], key: string, on: boolean): string[] =>
    on ? [...new Set([...list, key])] : list.filter((k) => k !== key);

  return {
    layout,
    view,
    source,
    async load() {
      try {
        const { value } = await ctx.core.uiState.get({ key: layoutKey(ref()) });
        if (value && typeof value === 'object')
          layout.value = { ...emptyLayout(), ...(value as ColumnLayout) };
      } catch {
        // A layout that can't be read starts from the default.
      }
    },
    onResize: ({ column, width }) =>
      save({ ...layout.value, widths: { ...layout.value.widths, [column]: Math.round(width) } }),
    onReorder: ({ order }) => save({ ...layout.value, order: [...order] }),
    onVisibility: ({ hidden }) => save({ ...layout.value, hidden: [...hidden] }),
    onPin: ({ pinned }) => save({ ...layout.value, pinned: [...pinned] }),
    setHidden: (column, hidden) =>
      save({ ...layout.value, hidden: toggle(layout.value.hidden, column, hidden) }),
    setPinned: (column, pinned) =>
      save({ ...layout.value, pinned: toggle(layout.value.pinned, column, pinned) }),
    reset: () => save(emptyLayout()),
  };
}
