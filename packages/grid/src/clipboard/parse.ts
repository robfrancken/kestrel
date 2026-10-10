import { parseCsv } from './csv';
import { parseTsv } from './tsv';

// Which format clipboard text is in (WP 1.9 item 7). Spreadsheets and the grid's own copies are TSV, so a tab
// outside quotes means TSV. Without one, the text is CSV only when it has several lines with the same number
// of comma-separated cells and either three or more cells or a quoted cell: a line of prose with a comma, and
// one spreadsheet column of "Last, First" names or decimal commas ("1,5"), stay one column.

export type ClipboardFormat = 'tsv' | 'csv';

export function detectFormat(text: string): ClipboardFormat {
  const tsv = parseTsv(text);
  if (tsv.some((row) => row.length > 1)) return 'tsv';
  const csv = parseCsv(text);
  const width = csv[0]?.length ?? 0;
  if (csv.length < 2 || width < 2 || csv.some((row) => row.length !== width)) return 'tsv';
  return width >= 3 || /(^|,)"/m.test(text) ? 'csv' : 'tsv';
}

export function parseClipboard(text: string): { format: ClipboardFormat; matrix: string[][] } {
  const format = detectFormat(text);
  return { format, matrix: format === 'csv' ? parseCsv(text) : parseTsv(text) };
}
