import type { ColumnMeta, EditableInfo, ObjectRef, ResultInfo, SafeModeLevel } from '@suite/contracts';
import { tokenize, type SqlDialect } from '@suite/sql-tools';

// Whether a query result can be edited in place (WP 3.1, spec 02 §2.5): every column comes from one table, that
// table's key is among the result columns, no column is computed, and the connection isn't read-only.

export type NotEditableReason = NonNullable<ResultInfo['notEditableReason']>;

/** The table a result's columns come from, as the driver reports it. */
export interface SourceTable {
  database: string | null;
  schema: string | null;
  table: string;
}

export interface EditabilityOptions {
  /** The statement joins or combines several row sources: never editable, even when they are the same table. */
  joined?: boolean;
}

const sameTable = (a: SourceTable, b: SourceTable): boolean =>
  a.table === b.table && a.schema === b.schema && a.database === b.database;

/** The one table every column comes from, or why there isn't one. */
export function resultSource(
  columns: ColumnMeta[],
  options: EditabilityOptions = {},
): { table: SourceTable } | { reason: NotEditableReason } {
  const sourced = columns.filter((c) => c.source !== null);
  if (sourced.length === 0) return { reason: 'unknownSource' };
  if (options.joined) return { reason: 'multipleTables' };
  const first = sourced[0]?.source;
  if (!first) return { reason: 'unknownSource' };
  const table: SourceTable = { database: first.database, schema: first.schema, table: first.table };
  if (sourced.some((c) => c.source && !sameTable(c.source, table))) return { reason: 'multipleTables' };
  if (sourced.length < columns.length) return { reason: 'computedColumns' };
  return { table };
}

/**
 * Decides a result's editability. `key` is the looked-up key of the table `resultSource` found (table column names,
 * null when it has none), or null when there was no lookup. Key columns map to result columns through
 * `source.column`, so aliases still match; a duplicated source column maps to its first occurrence.
 */
export function decideEditability(
  columns: ColumnMeta[],
  key: { table: ObjectRef; keyColumns: string[] | null } | null,
  level: SafeModeLevel,
  options: EditabilityOptions = {},
): { editable: EditableInfo | null; notEditableReason: NotEditableReason | null } {
  const no = (reason: NotEditableReason) => ({ editable: null, notEditableReason: reason });
  if (level === 'readOnly') return no('readOnly');
  const source = resultSource(columns, options);
  if ('reason' in source) return no(source.reason);
  if (!key) return no('unknownSource');
  if (!key.keyColumns || key.keyColumns.length === 0) return no('noKeyColumns');
  const names: string[] = [];
  for (const keyColumn of key.keyColumns) {
    const match = columns.find((c) => c.source?.column === keyColumn);
    if (!match) return no('noKeyColumns');
    names.push(match.name);
  }
  return { editable: { table: { ...key.table }, keyColumns: names }, notEditableReason: null };
}

/** Words that start a clause after FROM's list of row sources. */
const FROM_ENDS = new Set(['WHERE', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'OFFSET', 'FETCH', 'WINDOW', 'FOR']);
/** Words that make a statement read more than one row source. */
const COMBINES = new Set(['JOIN', 'UNION', 'INTERSECT', 'EXCEPT', 'WITH']);

/**
 * True when the statement reads several row sources at its top level: a JOIN, a comma in FROM, a set operation or
 * a CTE. A self-join reports one source table, so the columns alone can't tell (Review Focus 2).
 */
export function joinsSources(sql: string, dialect: SqlDialect): boolean {
  let depth = 0;
  let inFrom = false;
  for (const token of tokenize(sql, dialect)) {
    if (token.type === 'punctuation' || token.type === 'operator') {
      if (token.text === '(') depth++;
      else if (token.text === ')') depth = Math.max(0, depth - 1);
      else if (token.text === ',' && depth === 0 && inFrom) return true;
      continue;
    }
    if (token.type !== 'keyword' && token.type !== 'identifier') continue;
    const word = token.text.toUpperCase();
    if (COMBINES.has(word)) return true;
    if (depth > 0) continue;
    if (word === 'FROM') inFrom = true;
    else if (FROM_ENDS.has(word)) inFrom = false;
  }
  return false;
}
