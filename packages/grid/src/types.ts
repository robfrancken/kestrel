import type { CellKind, CellValue } from '@suite/contracts';
import type { Component, Ref } from 'vue';

// Spec 02 §9.4: the data the grid shows and how it talks back. WP 1.9 builds <DataGrid> on these.

export interface GridColumn {
  /** Stable id: the column name, or name#index for duplicate names. */
  key: string;
  name: string;
  typeName: string;
  kind: CellKind;
  width?: number;
  pinned?: boolean;
  hidden?: boolean;
  isPrimaryKey?: boolean;
  foreignKey?: { schema: string | null; table: string; column: string } | null;
  editable?: boolean;
  enumValues?: string[] | null;
  nullable?: boolean | null;
}

export interface RowSource {
  readonly columns: Readonly<Ref<GridColumn[]>>;
  readonly rowCount: Readonly<Ref<number>>;
  readonly complete: Readonly<Ref<boolean>>;
  /** Bumps when cached rows change. */
  readonly version: Readonly<Ref<number>>;
  /** Synchronous, from cache. */
  getRow(index: number): readonly CellValue[] | undefined;
  /** Fetch into the cache. */
  ensureRange(start: number, end: number): Promise<void>;
}

export interface GridEditState {
  /** Row index → changed column keys. */
  dirty: ReadonlyMap<number, ReadonlySet<string>>;
  /** Virtual row indexes appended after rowCount. */
  inserted: readonly number[];
  deleted: ReadonlySet<number>;
  /** Staged value overrides. */
  valueAt(row: number, columnKey: string): CellValue | undefined;
}

export type GridTarget =
  | { kind: 'cell'; row: number; column: string }
  | { kind: 'header'; column: string }
  | { kind: 'gutter'; row: number }
  | { kind: 'empty' };

export type GridMenuItem =
  | {
      type: 'item';
      id: string;
      label: string;
      /** A tooltip, such as a foreign key's constraint name (database 1.x §3.1). */
      title?: string;
      icon?: Component;
      shortcut?: string;
      disabled?: boolean;
      destructive?: boolean;
      run(): void;
    }
  | { type: 'separator' }
  | { type: 'submenu'; label: string; items: GridMenuItem[] };
