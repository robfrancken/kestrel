import type { CellValue } from '@suite/contracts';

import { textOf } from './text';
import { lineFormatter, type FormatOptions, type RowFormatter } from './types';

// RFC 4180 CSV: fields holding a comma, quote, CR or LF are quoted, with quotes doubled. Rows end with LF.

const field = (text: string): string => (/[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

export function csvFormatter(options: FormatOptions): RowFormatter {
  return lineFormatter(
    options.includeHeaders ? [options.columns.map(field).join(',')] : [],
    (row: CellValue[]) => row.map((v) => field(textOf(v))).join(','),
  );
}
