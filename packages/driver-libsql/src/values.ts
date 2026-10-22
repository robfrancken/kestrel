import type { RowsResult } from '@libsql/hrana-client';
import type { CellValue, ColumnMeta } from '@suite/contracts';
import { cellValue, columnMetas, type QueryRow, type RawColumn } from '@suite/driver-sqlite/family';

// A Hrana result as CellValues (WP 5.7 plan §2.7): SQLite's own rules (the family's columnMetas and cellValue), so a
// table reads the same through either driver. Hrana gives a column's name and declared type, not its table, so query
// results aren't editable; integers arrive as bigint (intMode 'bigint') and BLOBs as ArrayBuffers.

/** libSQL's vector types: SQLite's affinity rules would call `FLOAT32(3)` a number, but its values are bytes. */
const VECTOR =
  /^\s*(?:F32_BLOB|F64_BLOB|F16_BLOB|FB16_BLOB|F8_BLOB|F1BIT_BLOB|FLOAT32|FLOAT64|FLOAT16|FLOATB16|FLOAT8|FLOAT1BIT)\s*(?:\(|$)/i;

export const isVectorType = (declared: string | null): boolean => declared !== null && VECTOR.test(declared);

const local = (value: unknown): unknown => (value instanceof ArrayBuffer ? new Uint8Array(value) : value);

/** Each row's values in column order, BLOBs as Uint8Array. */
const rowsOf = (result: RowsResult): unknown[][] =>
  result.rows.map((row) => Array.from({ length: result.columnNames.length }, (_, i) => local(row[i])));

export function resultOf(result: RowsResult): { columns: ColumnMeta[]; rows: CellValue[][] } {
  const raw: RawColumn[] = result.columnNames.map((name, i) => ({
    name: name ?? '',
    column: null,
    table: null,
    database: null,
    type: result.columnDecltypes[i] ?? null,
  }));
  const values = rowsOf(result);
  const columns = columnMetas(raw, values[0]).map((meta, i) =>
    isVectorType(raw[i]?.type ?? null) ? { ...meta, kind: 'binary' as const } : meta,
  );
  const kinds = columns.map((column) => column.kind);
  return { columns, rows: values.map((row) => row.map((value, i) => cellValue(value, kinds[i] ?? 'other'))) };
}

/** A catalog query's rows as objects keyed by column name, for the SQLite introspection (`Run`). */
export const objectsOf = (result: RowsResult): QueryRow[] =>
  rowsOf(result).map((row) =>
    Object.fromEntries(result.columnNames.map((name, i) => [name ?? String(i), row[i]])),
  );
