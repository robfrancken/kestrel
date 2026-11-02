import type { CellValue, ExportFormat, ExportOptions } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';

import { createFormatter, type RowFormat, type RowFormatter } from '#core/formats';

export { createTempFileWriter, type TempFileWriter } from '../io';

// The export formats (WP 2.5 item 2) over the shared row formatters, with the export options mapped onto them, and a
// final line ending so the file ends like a text file. The BOM starts the file, so the export writes it (export.ts).

const FORMATS: Record<ExportFormat, RowFormat> = {
  csv: 'csv',
  tsv: 'tsv',
  json: 'json',
  ndjson: 'ndjson',
  sql: 'sqlInsert',
};

/** File extension per format, for one-file-per-table exports. */
export const EXTENSIONS: Record<ExportFormat, string> = {
  csv: 'csv',
  tsv: 'tsv',
  json: 'json',
  ndjson: 'ndjson',
  sql: 'sql',
};

/** Default rows per INSERT for SQL exports. */
export const DEFAULT_ROWS_PER_INSERT = 1;

/**
 * T-SQL (WP 5.3 plan §2.11): SQL Server takes at most 1,000 rows in one INSERT … VALUES, and a script runs batch by
 * batch, so a GO line ends every 1,000 statements, and the last.
 */
const TSQL_MAX_ROWS_PER_INSERT = 1000;
const TSQL_STATEMENTS_PER_BATCH = 1000;

/** A table's DDL as the start of a SQL file: a statement end, unless it ends with a T-SQL GO line, then a blank line. */
export function ddlScript(ddl: string, nl: string): string {
  const text = ddl.trim();
  if (text === '') return '';
  const ended = text.endsWith(';') || /(^|\n)GO$/i.test(text);
  return `${ended ? text : `${text};`}${nl}${nl}`.replace(/\r?\n/g, nl);
}

export function createExportFormatter(
  format: ExportFormat,
  options: ExportOptions,
  context: {
    columns: string[];
    tableName: string;
    dialect?: Pick<Dialect, 'quoteIdentifier' | 'literal' | 'sqlToolsDialect'>;
  },
): RowFormatter {
  const newline = options.lineEnding === 'crlf' ? '\r\n' : '\n';
  const tsql = context.dialect?.sqlToolsDialect === 'sqlserver';
  const rowsPerInsert = options.sqlRowsPerInsert ?? DEFAULT_ROWS_PER_INSERT;
  const inner = createFormatter(FORMATS[format], {
    columns: context.columns,
    includeHeaders: options.header ?? true,
    tableName: options.sqlTableName ?? context.tableName,
    ...(context.dialect ? { dialect: context.dialect } : {}),
    ...(options.delimiter !== undefined ? { delimiter: options.delimiter } : {}),
    ...(options.quote !== undefined ? { quote: options.quote } : {}),
    ...(options.escape !== undefined ? { escape: options.escape } : {}),
    nullText: options.nullText ?? '',
    newline,
    pretty: options.pretty ?? false,
    rowsPerInsert: tsql ? Math.min(rowsPerInsert, TSQL_MAX_ROWS_PER_INSERT) : rowsPerInsert,
    ...(tsql ? { statementsPerBatch: TSQL_STATEMENTS_PER_BATCH } : {}),
  });
  let written = false;
  const track = (text: string): string => {
    if (text.length > 0) written = true;
    return text;
  };
  return {
    begin: () => track(inner.begin()),
    rows: (rows: CellValue[][]) => track(inner.rows(rows)),
    end: () => {
      const text = track(inner.end());
      return written ? text + newline : text;
    },
  };
}
