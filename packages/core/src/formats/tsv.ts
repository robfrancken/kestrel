import type { CellValue } from '@suite/contracts';

import { textOf } from './text';
import { lineFormatter, type FormatOptions, type RowFormatter } from './types';

// Tab-separated values, with backslash escapes for tabs, newlines, carriage returns and backslashes (the text format
// of Postgres COPY), so every row stays on one line.

const ESCAPES: Record<string, string> = { '\\': '\\\\', '\t': '\\t', '\n': '\\n', '\r': '\\r' };
const field = (text: string): string => text.replace(/[\\\t\n\r]/g, (c) => ESCAPES[c] ?? c);

export function tsvFormatter(options: FormatOptions): RowFormatter {
  return lineFormatter(
    options.includeHeaders ? [options.columns.map(field).join('\t')] : [],
    (row: CellValue[]) => row.map((v) => field(textOf(v))).join('\t'),
  );
}
