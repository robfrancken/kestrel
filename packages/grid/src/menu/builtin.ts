import type { GridLabels } from '../labels';
import type { Platform } from '../selection/keyboard';
import type { GridMenuItem, GridTarget } from '../types';

// The grid's own context-menu items (WP 1.9 items 6–9), appended after the owner's items: edit the cell, Set NULL
// and Set DEFAULT on the selection; copy in the default format, with headers, or in another format (CSV without
// or with headers, DATA-9); select a column from its header; follow a foreign key (the keyboard path to the
// cell's arrow button). Editing items stay in the menu but disabled where an editable grid can't edit, so the
// menu doesn't change shape between cells; a read-only grid shows none.

export type CopyFormat = 'tsv' | 'csv' | 'json' | 'markdown' | 'sqlInsert';

export interface BuiltinContext {
  labels: GridLabels;
  platform: Platform;
  hasSelection: boolean;
  /** Whether the target cell holds a foreign key worth following (a non-NULL value in an FK column). */
  canFollow: boolean;
  copy(format: CopyFormat, includeHeaders: boolean): void;
  selectColumn(column: string): void;
  follow(row: number, column: string): void;
  /** Editing items for a cell target; absent in a read-only grid (WP 1.9 item 6). */
  editing?: EditingContext;
}

export interface EditingContext {
  readOnly: boolean;
  canEdit: boolean;
  canSetNull: boolean;
  canSetDefault: boolean;
  edit(): void;
  setNull(): void;
  setDefault(): void;
  /** Insert a row after the target row. */
  insertRow(): void;
}

export function builtinItems(target: GridTarget, ctx: BuiltinContext): GridMenuItem[] {
  const { labels } = ctx;
  const items: GridMenuItem[] = [];
  const editing = ctx.editing;
  if (target.kind === 'cell' && editing) {
    items.push(
      {
        type: 'item',
        id: 'grid.editCell',
        label: labels.editCell,
        shortcut: 'Enter',
        disabled: !editing.canEdit,
        run: () => editing.edit(),
      },
      {
        type: 'item',
        id: 'grid.setNull',
        label: labels.setNull,
        disabled: !editing.canSetNull,
        run: () => editing.setNull(),
      },
      {
        type: 'item',
        id: 'grid.setDefault',
        label: labels.setDefault,
        disabled: !editing.canSetDefault,
        run: () => editing.setDefault(),
      },
    );
  }
  if ((target.kind === 'cell' || target.kind === 'gutter') && editing) {
    items.push(
      {
        type: 'item',
        id: 'grid.insertRow',
        label: labels.insertRow,
        disabled: editing.readOnly,
        run: () => editing.insertRow(),
      },
      { type: 'separator' },
    );
  }
  if (target.kind === 'cell' && ctx.canFollow) {
    items.push({
      type: 'item',
      id: 'grid.followForeignKey',
      label: labels.followForeignKey,
      run: () => ctx.follow(target.row, target.column),
    });
  }
  if (target.kind === 'header') {
    items.push({
      type: 'item',
      id: 'grid.selectColumn',
      label: labels.selectColumn,
      run: () => ctx.selectColumn(target.column),
    });
  }
  if (ctx.hasSelection) {
    // JSON, Markdown and INSERT always name the columns; CSV may or may not have a header line.
    const copyAs = (
      format: CopyFormat,
      label: string,
      includeHeaders = true,
      id: string = format,
    ): GridMenuItem => ({
      type: 'item',
      id: `grid.copyAs.${id}`,
      label,
      run: () => ctx.copy(format, includeHeaders),
    });
    items.push(
      {
        type: 'item',
        id: 'grid.copy',
        label: labels.copy,
        shortcut: ctx.platform === 'mac' ? '⌘C' : 'Ctrl+C',
        run: () => ctx.copy('tsv', false),
      },
      {
        type: 'item',
        id: 'grid.copyWithHeaders',
        label: labels.copyWithHeaders,
        run: () => ctx.copy('tsv', true),
      },
      {
        type: 'submenu',
        label: labels.copyAs,
        items: [
          copyAs('csv', labels.copyCsv, false),
          copyAs('csv', labels.copyCsvWithHeaders, true, 'csvWithHeaders'),
          copyAs('json', labels.copyJson),
          copyAs('markdown', labels.copyMarkdown),
          copyAs('sqlInsert', labels.copySqlInsert),
        ],
      },
    );
  }
  // No trailing separator when nothing follows the editing items.
  if (items.at(-1)?.type === 'separator') items.pop();
  return items;
}

/** The owner's items, then the grid's, with one separator between them. */
export function menuFor(owner: readonly GridMenuItem[], builtin: readonly GridMenuItem[]): GridMenuItem[] {
  if (!owner.length) return [...builtin];
  if (!builtin.length) return [...owner];
  return [...owner, { type: 'separator' }, ...builtin];
}
