import type { CellValue } from '@suite/contracts';

import { textOf } from './text';
import { lineFormatter, type FormatOptions, type RowFormatter } from './types';

// Tab-separated values, with backslash escapes for tabs, newlines, carriage returns and backslashes (the text format
// of Postgres COPY), so every row stays on one line. Exports may set the NULL text (e.g. \N) and the line ending.

const ESCAPES: Record<string, string> = { '\\': '\\\\', '\t': '\\t', '\n': '\\n', '\r': '\\r' };
const field = (text: string): string => text.replace(/[\\\t\n\r]/g, (c) => ESCAPES[c] ?? c);

export function tsvFormatter(options: FormatOptions): RowFormatter {
  const delimiter = options.delimiter ?? '\t';
  const cell = (value: CellValue): string =>
    value === null ? (options.nullText ?? '') : field(textOf(value));
  return lineFormatter(
    options.includeHeaders ? [options.columns.map(field).join(delimiter)] : [],
    (row: CellValue[]) => row.map(cell).join(delimiter),
    options.newline,
  );
}
