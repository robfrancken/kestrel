import type { TableStructure } from '@suite/contracts';

import { buildStructure, type ColumnRow, type TableCatalog } from '#driver-postgres/introspect/table';

// A CockroachDB table's structure (WP 5.6 plan §2.2, Q6), from the same catalog rows as Postgres's, with two
// differences.
// - A table without a primary key gets a hidden `rowid` column with a key over it: both stay hidden, so the table
//   has no key and isn't editable, as on Postgres.
// - CockroachDB lists an identity column's nextval(…) in pg_attrdef, and writes SERIAL as `DEFAULT unique_rowid()`:
//   both count as generated, and an identity shows no default.

/** COLUMNS' rows on CockroachDB, which say whether the column is hidden. */
type CockroachColumnRow = ColumnRow & { hidden?: boolean };

const UNIQUE_ROWID = /^unique_rowid\(\)$/i;

/** The catalog without hidden columns, nor a key, constraint or index whose columns are all hidden. */
export function withoutHidden(table: TableCatalog): TableCatalog {
  const columns = table.columns as CockroachColumnRow[];
  const hidden = new Set(columns.filter((column) => column.hidden === true).map((column) => column.name));
  if (hidden.size === 0 && columns.every((column) => column.identity === '')) return table;
  const allHidden = (names: (string | null)[]): boolean =>
    names.length > 0 && names.every((name) => name !== null && hidden.has(name));
  return {
    ...table,
    columns: columns
      .filter((column) => !hidden.has(column.name))
      .map((column) => (column.identity === '' ? column : { ...column, default: null })),
    constraints: table.constraints.filter((constraint) => !allHidden(constraint.columns)),
    indexes: table.indexes.filter((index) => !allHidden(index.columns.map((column) => column.name))),
  };
}

/** The TableStructure for CockroachDB's catalog rows: pure, so it is unit-tested without a server. */
export function cockroachStructure(database: string, table: TableCatalog): TableStructure {
  const structure = buildStructure(database, withoutHidden(table));
  return {
    ...structure,
    columns: structure.columns.map((column) =>
      column.default !== null && UNIQUE_ROWID.test(column.default.trim())
        ? { ...column, autoIncrement: true }
        : column,
    ),
  };
}
