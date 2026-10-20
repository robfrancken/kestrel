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

export function createExportFormatter(
  format: ExportFormat,
  options: ExportOptions,
  context: { columns: string[]; tableName: string; dialect?: Pick<Dialect, 'quoteIdentifier' | 'literal'> },
): RowFormatter {
  const newline = options.lineEnding === 'crlf' ? '\r\n' : '\n';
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
    rowsPerInsert: options.sqlRowsPerInsert ?? DEFAULT_ROWS_PER_INSERT,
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
