import { parseCsv } from './csv';
import { parseTsv } from './tsv';

// Which format clipboard text is in (WP 1.9 item 7). Spreadsheets and the grid's own copies are TSV, so a tab
// outside quotes means TSV. Without one, the text is CSV only when it has several lines with the same number
// of comma-separated cells (more than one): a single line of prose with a comma stays one cell.

export type ClipboardFormat = 'tsv' | 'csv';

export function detectFormat(text: string): ClipboardFormat {
  const tsv = parseTsv(text);
  if (tsv.some((row) => row.length > 1)) return 'tsv';
  const csv = parseCsv(text);
  const width = csv[0]?.length ?? 0;
  return csv.length > 1 && width > 1 && csv.every((row) => row.length === width) ? 'csv' : 'tsv';
}

export function parseClipboard(text: string): { format: ClipboardFormat; matrix: string[][] } {
  const format = detectFormat(text);
  return { format, matrix: format === 'csv' ? parseCsv(text) : parseTsv(text) };
}
