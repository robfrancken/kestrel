import { CAPTURE_REDACTED, type CellValue, type RowsDiffTable, type SnapshotRow } from '@suite/contracts';

import { cellText } from '#app/shared/foreign-keys/cell-text';

// The step diff as the view shows it (capture and snapshot design §14, WP 13.19b): every value as plain text, which
// the view puts in the page as text only, a value that looks like HTML included; NULL, a secret column's [redacted]
// and a value the core cut at 1 KiB each marked; a column a row doesn't have left blank.

export interface ShownCell {
  text: string;
  /** The whole text, for the tooltip. */
  full: string;
  kind: 'value' | 'null' | 'redacted' | 'cut' | 'absent';
  /** A cut value's whole size, in bytes. */
  size?: number;
}

export function shownCell(value: CellValue): ShownCell {
  if (value === null) return { text: 'NULL', full: 'NULL', kind: 'null' };
  if (value === CAPTURE_REDACTED) return { text: value, full: value, kind: 'redacted' };
  const { text, full } = cellText(value);
  // The core cut it at 1 KiB: an ellipsis says so.
  if (typeof value === 'object' && value.$t === 'large')
    return { text: `${text}…`, full, kind: 'cut', size: value.size };
  return { text, full, kind: 'value' };
}

const ABSENT: ShownCell = { text: '', full: '', kind: 'absent' };

/** Rows under every column any of them has, in the order they first appear. */
function grid(rows: SnapshotRow[]): { columns: string[]; rows: ShownCell[][] } {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return {
    columns,
    rows: rows.map((row) =>
      columns.map((column) => (Object.hasOwn(row, column) ? shownCell(row[column] ?? null) : ABSENT)),
    ),
  };
}

export interface UpdateLine {
  /** The row's key as text: `id = 1, region = eu`. */
  key: string;
  column: string;
  from: ShownCell;
  to: ShownCell;
}

export interface TableView {
  name: string;
  keyless: boolean;
  counts: { inserted: number; updated: number; deleted: number; omitted: number };
  inserted: { columns: string[]; rows: ShownCell[][] };
  deleted: { columns: string[]; rows: ShownCell[][] };
  updated: UpdateLine[];
}

export function tableView(table: RowsDiffTable): TableView {
  return {
    name: table.name,
    keyless: table.keyless,
    counts: {
      inserted: table.inserted.length,
      updated: table.updated.length,
      deleted: table.deleted.length,
      omitted: table.omitted,
    },
    inserted: grid(table.inserted),
    deleted: grid(table.deleted),
    updated: table.updated.flatMap(({ key, changes }) => {
      const keyText = Object.entries(key)
        .map(([column, value]) => `${column} = ${shownCell(value).text}`)
        .join(', ');
      return Object.entries(changes).map(([column, change]) => ({
        key: keyText,
        column,
        from: shownCell(change.from),
        to: shownCell(change.to),
      }));
    }),
  };
}
