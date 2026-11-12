import { lit, str, type TextRow } from './catalog';

// How table() and tables() (WP 5.12) shape their part queries: filtered on one table or a whole database, each row
// naming its table first, and grouped by it.

/** What the part queries read: one table of a database, or (`table` null) every one. */
export interface Target {
  database: string;
  table: string | null;
}

/** The filter on `target`, over the columns that name the database and the table. */
export const filter = (target: Target, schemaColumn = 'TABLE_SCHEMA', tableColumn = 'TABLE_NAME'): string =>
  `${schemaColumn} = ${lit(target.database)}` +
  (target.table === null ? '' : ` AND ${tableColumn} = ${lit(target.table)}`);

/** Rows whose first cell is their table's name, grouped by it, without it, in their order. */
export function byTable(rows: TextRow[]): Map<string, TextRow[]> {
  const out = new Map<string, TextRow[]>();
  for (const [table, ...row] of rows) {
    const list = out.get(str(table)) ?? [];
    list.push(row);
    out.set(str(table), list);
  }
  return out;
}

/** Each table's rows of `groups`, built by `build`. */
export const mapGroups = <T>(
  groups: Map<string, TextRow[]>,
  build: (rows: TextRow[], table: string) => T,
): Map<string, T> => new Map([...groups].map(([table, rows]) => [table, build(rows, table)]));
