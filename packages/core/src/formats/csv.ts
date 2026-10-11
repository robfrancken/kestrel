import type { CellValue } from '@suite/contracts';

import { textOf } from './text';
import { lineFormatter, type FormatOptions, type RowFormatter } from './types';

// RFC 4180 CSV: fields holding the delimiter, a quote, CR or LF are quoted, with quotes doubled. Rows end with LF.
// Exports may change the delimiter, quote, escape, NULL text and line ending.

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function csvFormatter(options: FormatOptions): RowFormatter {
  const delimiter = options.delimiter ?? ',';
  const quote = options.quote ?? '"';
  const escape = options.escape ?? quote;
  const { nullText } = options;
  const special = new RegExp(`[\r\n]|${[delimiter, quote, escape].map(escapeRegExp).join('|')}`);
  const inside = new RegExp([...new Set([escape, quote])].map(escapeRegExp).join('|'), 'g');
  const quoted = (text: string): string => `${quote}${text.replace(inside, (c) => escape + c)}${quote}`;
  const field = (text: string): string => (special.test(text) ? quoted(text) : text);
  const cell = (value: CellValue): string => {
    if (value === null) return nullText ?? '';
    const text = textOf(value);
    // With a NULL text set, a text that reads as NULL is quoted so the two stay distinct.
    return nullText !== undefined && text === nullText ? quoted(text) : field(text);
  };
  return lineFormatter(
    options.includeHeaders ? [options.columns.map(field).join(delimiter)] : [],
    (row: CellValue[]) => row.map(cell).join(delimiter),
    options.newline,
  );
}
