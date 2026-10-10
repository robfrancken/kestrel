import type { GridLabels } from '../labels';
import type { Platform } from '../selection/keyboard';
import type { GridMenuItem, GridTarget } from '../types';

// The grid's own context-menu items (WP 1.9 items 7, 8 and 9), appended after the owner's items: copy in the
// default format, with headers, or in another format; select a column from its header; follow a foreign key
// (the keyboard path to the cell's arrow button).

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
}

export function builtinItems(target: GridTarget, ctx: BuiltinContext): GridMenuItem[] {
  const { labels } = ctx;
  const items: GridMenuItem[] = [];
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
    const copyAs = (format: CopyFormat, label: string): GridMenuItem => ({
      type: 'item',
      id: `grid.copyAs.${format}`,
      label,
      run: () => ctx.copy(format, true),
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
          copyAs('csv', labels.copyCsv),
          copyAs('json', labels.copyJson),
          copyAs('markdown', labels.copyMarkdown),
          copyAs('sqlInsert', labels.copySqlInsert),
        ],
      },
    );
  }
  return items;
}

/** The owner's items, then the grid's, with one separator between them. */
export function menuFor(owner: readonly GridMenuItem[], builtin: readonly GridMenuItem[]): GridMenuItem[] {
  if (!owner.length) return [...builtin];
  if (!builtin.length) return [...owner];
  return [...owner, { type: 'separator' }, ...builtin];
}
