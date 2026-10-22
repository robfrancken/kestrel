import { visibleControls } from '#app/shared/controls';
import type { DiagramColumn, DiagramTable } from '../model/model';
import { drawnColumns, headerText } from '../model/sizes';

// Server text on screen (WP 5.8 plan §3): table, column, schema and type names, and comments, are the database's.
// The canvas, the list and the details show them through Vue's text interpolation only, after visibleControls(), so a
// bidi override or a control character shows as an escape and can't reorder what's around it.

export const shown = (text: string): string => visibleControls(text);

/** At most `max` characters, the last one an ellipsis when cut. */
export function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, Math.max(max - 1, 1)).join('')}…`;
}

/** A table's name as the node's header shows it (a stub with its schema or database). */
export const tableLabel = (table: DiagramTable): string => shown(headerText(table));

/** The part of a table's test ids that names it: its name, or `<schema>.<name>` for a stub. */
export const testKey = (table: DiagramTable): string =>
  table.stub ? `${table.ref.schema ?? table.ref.database ?? ''}.${table.ref.name}` : table.ref.name;

/** The key marker a column row shows, as locale keys: a primary key, else a foreign key, else a unique one. */
export const markerOf = (column: DiagramColumn): 'pk' | 'fk' | 'uq' | null =>
  column.primaryKey ? 'pk' : column.foreignKey ? 'fk' : column.unique ? 'uq' : null;

export interface NodeText {
  header: string;
  rows: { key: string; marker: string; name: string; type: string }[];
  /** Columns past NODE_MAX_COLUMNS, for the row that counts them. */
  hidden: number;
}

/**
 * What a node of `width` px shows, for the canvas and the SVG export alike: its header, and each drawn column's key
 * marker (in `marker`'s words), name and type ("?" when nullable), clipped to fit (Geist Mono 12 px, about 7.2 px a
 * character).
 */
export function nodeText(
  table: DiagramTable,
  width: number,
  compact: boolean,
  marker: (kind: 'pk' | 'fk' | 'uq') => string,
): NodeText {
  const fits = Math.max(Math.floor((width - 20) / 7.2), 4);
  const { columns, hidden } = drawnColumns(table, compact);
  return {
    header: clip(tableLabel(table), fits),
    hidden,
    rows: columns.map((column) => {
      const type = clip(shown(column.dataType), 18) + (column.nullable ? ' ?' : '');
      const kind = markerOf(column);
      return {
        key: column.name,
        marker: kind ? marker(kind) : '',
        name: clip(shown(column.name), Math.max(fits - 5 - [...type].length, 3)),
        type,
      };
    }),
  };
}
