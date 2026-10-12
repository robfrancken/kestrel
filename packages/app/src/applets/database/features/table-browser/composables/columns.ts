import type { CellValue, ObjectRef, ResultInfo, TableStructure } from '@suite/contracts';
import type { GridColumn, RowSource } from '@suite/grid';
import { computed, shallowRef, type ComputedRef, type ShallowRef } from 'vue';

import { gridColumns } from '../../../../../shared/grid/result-row-source';
import type { FeatureContext } from '../../../../../shell/types';
import { plain } from '../types';

// Column layouts (WP 2.2 item 5, DATA-5): order, widths, hidden and pinned columns, persisted per table in uiState
// under `tableBrowser.columns:<conn>:<db>.<schema>.<table>` (spec 02 §2.10). The grid has no prop for a column
// order, and a column's position in `source.columns` is its position in every row, so the grid gets a view of the
// page's source whose columns, and rows, are in the user's order; `map` turns a view position back into the
// result's.

export interface ColumnLayout {
  order: string[];
  widths: Record<string, number>;
  hidden: string[];
  pinned: string[];
}

export const emptyLayout = (): ColumnLayout => ({ order: [], widths: {}, hidden: [], pinned: [] });

export const layoutKey = (ref: ObjectRef): string =>
  `tableBrowser.columns:${ref.connectionId}:${ref.database ?? ''}.${ref.schema ?? ''}.${ref.name}`;

export interface ColumnView {
  columns: GridColumn[];
  /** View position → result position. */
  map: number[];
}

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

export function applyLayout(columns: readonly GridColumn[], layout: ColumnLayout): ColumnView {
  const rank = new Map(layout.order.map((key, i) => [key, i]));
  const indexed = columns.map((column, index) => ({ column, index }));
  // Columns the saved order doesn't know (new ones) keep their place after the known ones.
  indexed.sort(
    (a, b) =>
      (rank.get(a.column.key) ?? layout.order.length + a.index) -
      (rank.get(b.column.key) ?? layout.order.length + b.index),
  );
  const hidden = new Set(layout.hidden);
  const pinned = new Set(layout.pinned);
  return {
    columns: indexed.map(({ column }) => {
      const width = layout.widths[column.key];
      return {
        ...column,
        ...(width === undefined ? {} : { width }),
        hidden: hidden.has(column.key),
        pinned: pinned.has(column.key),
      };
    }),
    map: indexed.map(({ index }) => index),
  };
}

/** A RowSource over `base` with the view's columns, rows permuted to match (cached per row). */
export function createViewSource(base: RowSource, view: () => ColumnView): RowSource {
  const columns = computed(() => view().columns);
  let lastMap: number[] | null = null;
  let identity = true;
  let cache = new WeakMap<readonly CellValue[], readonly CellValue[]>();
  return {
    columns,
    rowCount: base.rowCount,
    complete: base.complete,
    version: base.version,
    ensureRange: (start, end) => base.ensureRange(start, end),
    getRow(index) {
      const row = base.getRow(index);
      if (!row) return row;
      const { map } = view();
      if (map !== lastMap) {
        lastMap = map;
        identity = map.every((from, to) => from === to);
        cache = new WeakMap();
      }
      if (identity) return row;
      let permuted = cache.get(row);
      if (!permuted) {
        permuted = map.map((from) => row[from] ?? null);
        cache.set(row, permuted);
      }
      return permuted;
    },
  };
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
