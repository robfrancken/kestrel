import type { CellKind, ColumnMeta } from '@suite/contracts';

// Column metadata from better-sqlite3's `stmt.columns()` (WP 1.3 item 3). The declared type's name decides the kind
// where it is telling (DATE, BOOLEAN…), then SQLite's affinity rules; columns with no declared type take the storage
// class of the first row's value. Runs in the worker, so it imports only types.

/** What `stmt.columns()` returns for one column. */
export interface RawColumn {
  name: string;
  column: string | null;
  table: string | null;
  database: string | null;
  type: string | null;
}

const BY_NAME: [RegExp, CellKind][] = [
  [/BOOL/, 'boolean'],
  [/DATETIME|TIMESTAMP/, 'timestamp'],
  [/DATE/, 'date'],
  [/TIME/, 'time'],
  [/JSON/, 'json'],
  [/UUID/, 'uuid'],
  [/BIGINT|BIG INT|INT8/, 'bigint'],
];

/** The kind a declared type suggests; null when nothing is declared. */
export function kindOfDeclared(declared: string | null): CellKind | null {
  const type = declared?.trim().toUpperCase() ?? '';
  if (type === '') return null;
  for (const [pattern, kind] of BY_NAME) if (pattern.test(type)) return kind;
  // SQLite's affinity rules (datatype3.html §3.1), in their order.
  if (type.includes('INT')) return 'number';
  if (/CHAR|CLOB|TEXT/.test(type)) return 'text';
  if (type.includes('BLOB')) return 'binary';
  return 'number';
}

/** The storage class of a value, as a kind and a type name. */
function storageClass(value: unknown): [CellKind, string] {
  if (typeof value === 'bigint') return ['number', 'INTEGER'];
  if (typeof value === 'number') return ['number', 'REAL'];
  if (typeof value === 'string') return ['text', 'TEXT'];
  if (value instanceof Uint8Array) return ['binary', 'BLOB'];
  return ['other', ''];
}

export function columnMetas(columns: RawColumn[], firstRow: unknown[] | undefined): ColumnMeta[] {
  return columns.map((column, i) => {
    const declared = kindOfDeclared(column.type);
    const [kind, typeName] = declared ? [declared, column.type ?? ''] : storageClass(firstRow?.[i]);
    return {
      name: column.name,
      typeName,
      kind,
      nullable: null,
      source:
        column.table !== null && column.column !== null
          ? { database: null, schema: null, table: column.table, column: column.column }
          : null,
    };
  });
}
