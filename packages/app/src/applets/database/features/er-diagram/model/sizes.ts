import { visibleControls } from '#app/shared/controls';
import type { DiagramColumn, DiagramTable } from './model';

// A node's size from its text (WP 5.8 plan §2.4): nodes are drawn in Geist Mono 12 px, about 7.2 px per character, so
// the layout can size them without measuring the DOM. A column row reads "PK name type ?".

export const NODE_HEADER = 28;
export const NODE_ROW = 20;
export const NODE_MIN_WIDTH = 180;
export const NODE_MAX_WIDTH = 420;
/** Columns drawn in one node; a row counts the rest, and the details panel lists them all. */
export const NODE_MAX_COLUMNS = 100;

const CHAR_WIDTH = 7.2;
const PADDING = 16;
/** The marker ("PK "), the gap between name and type, and the nullable mark (" ?"). */
const ROW_EXTRA_CHARS = 3 + 2 + 2;

/** Characters as drawn: control and bidi characters show as escapes (`\u{202E}`), which take room. */
const length = (text: string): number => [...visibleControls(text)].length;
const isKey = (column: DiagramColumn): boolean => column.primaryKey || column.foreignKey || column.unique;

/** The column rows a node draws: key columns only in compact mode, at most NODE_MAX_COLUMNS, and how many are left. */
export function drawnColumns(
  table: DiagramTable,
  compact: boolean,
): { columns: DiagramColumn[]; hidden: number } {
  const shown = compact ? table.columns.filter(isKey) : table.columns;
  return { columns: shown.slice(0, NODE_MAX_COLUMNS), hidden: Math.max(shown.length - NODE_MAX_COLUMNS, 0) };
}

/** The header's text: a stub names its schema (or database), since it isn't in the diagram's scope. */
export function headerText(table: DiagramTable): string {
  const place = table.ref.schema ?? table.ref.database;
  return table.stub && place !== null ? `${place}.${table.ref.name}` : table.ref.name;
}

export function nodeSize(table: DiagramTable, compact: boolean): { width: number; height: number } {
  const { columns, hidden } = drawnColumns(table, compact);
  const longest = Math.max(
    length(headerText(table)),
    ...columns.map((c) => length(c.name) + length(c.dataType) + ROW_EXTRA_CHARS),
  );
  const width = Math.min(Math.max(PADDING + CHAR_WIDTH * longest, NODE_MIN_WIDTH), NODE_MAX_WIDTH);
  // A stub's one row says where it lives or that it wasn't read; a hidden count takes a row too.
  const rows = table.stub ? 1 : columns.length + (hidden > 0 ? 1 : 0);
  return { width: Math.round(width), height: NODE_HEADER + rows * NODE_ROW };
}
