import type { CellValue } from '@suite/contracts';

import { lineFormatter, type FormatOptions, type RowFormatter } from './types';

// One INSERT statement per row. With a Dialect, identifiers and literals are the engine's own; without one, standard
// SQL: "double-quoted" identifiers, 'single-quoted' strings with quotes doubled, typed literals for dates and times
// (DATE '…', TIMESTAMP '…'), X'…' for binary and ARRAY[…] for arrays. Headers don't apply. With statementsPerBatch, a
// `GO` line ends each batch of that many statements and the last one, as SQL Server's tools split scripts.

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

export const quoteIdentifier = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const quoteString = (text: string): string => `'${text.replaceAll("'", "''")}'`;
const hexOf = (base64: string): string => Buffer.from(base64, 'base64').toString('hex');

/** A standard SQL literal for `value`. */
export function genericLiteral(value: CellValue): string {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : quoteString(String(value));
  if (typeof value === 'string') return quoteString(value);
  switch (value.$t) {
    case 'bigint':
    case 'decimal':
      return NUMBER.test(value.v) ? value.v : quoteString(value.v);
    case 'date':
      return `DATE ${quoteString(value.v)}`;
    case 'time':
      return `TIME ${quoteString(value.v)}`;
    case 'timestamp':
      return `TIMESTAMP ${quoteString(value.v)}`;
    case 'interval':
      return `INTERVAL ${quoteString(value.v)}`;
    case 'binary':
      return `X'${value.hex}'`;
    case 'bytes':
      return `X'${hexOf(value.base64)}'`;
    case 'array':
      return `ARRAY[${value.v.map(genericLiteral).join(', ')}]`;
    case 'large':
      return quoteString(value.preview);
    default:
      return quoteString(value.v);
  }
}

export function sqlInsertFormatter(options: FormatOptions): RowFormatter {
  const { dialect } = options;
  const identifier = dialect ? (name: string) => dialect.quoteIdentifier(name) : quoteIdentifier;
  const literal = dialect ? (value: CellValue) => dialect.literal(value) : genericLiteral;
  const nl = options.newline ?? '\n';
  const perInsert = Math.max(1, Math.trunc(options.rowsPerInsert ?? 1));
  const prefix = `INSERT INTO ${identifier(options.tableName ?? 'result')} (${options.columns.map(identifier).join(', ')}) VALUES`;
  const tuple = (row: CellValue[]): string => `(${row.map(literal).join(', ')})`;
  const perBatch = options.statementsPerBatch;
  let statements = 0;
  /** The GO line that follows statement number `statements` when it ends a batch, or the last one (`last`). */
  const go = (last: boolean): string =>
    perBatch !== undefined &&
    statements > 0 &&
    (last ? statements % perBatch !== 0 : statements % perBatch === 0)
      ? `${nl}GO`
      : '';
  if (perInsert === 1) {
    const lines = lineFormatter(
      [],
      (row: CellValue[]) => {
        statements++;
        return `${prefix} ${tuple(row)};${go(false)}`;
      },
      nl,
    );
    return { ...lines, end: () => go(true) };
  }
  // Several rows per statement: rows are held until a statement is full, so batches don't change the output.
  let held: string[] = [];
  const statement = (): string => {
    const text = `${statements++ === 0 ? '' : nl}${prefix}${nl}  ${held.join(`,${nl}  `)};`;
    held = [];
    return text + go(false);
  };
  return {
    begin: () => '',
    rows(rows) {
      let text = '';
      for (const row of rows) {
        held.push(tuple(row));
        if (held.length === perInsert) text += statement();
      }
      return text;
    },
    end: () => (held.length > 0 ? statement() : '') + go(true),
  };
}
