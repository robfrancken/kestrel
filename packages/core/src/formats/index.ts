import type { CellValue } from '@suite/contracts';

import { csvFormatter } from './csv';
import { jsonFormatter, ndjsonFormatter } from './json';
import { markdownFormatter } from './markdown';
import { sqlInsertFormatter } from './sql-insert';
import { tsvFormatter } from './tsv';
import type { FormatOptions, RowFormat, RowFormatter } from './types';

// Row formatters (spec 1.6 item 6, 01 §4.3): back results.copy and results.saveCell, and WP 2.5's exports, which
// stream large results through createFormatter batch by batch.

export type { FormatOptions, RowFormat, RowFormatter } from './types';
export { jsonValue, textOf } from './text';
export { genericLiteral } from './sql-insert';

const FORMATTERS: Record<RowFormat, (options: FormatOptions) => RowFormatter> = {
  tsv: tsvFormatter,
  csv: csvFormatter,
  json: jsonFormatter,
  ndjson: ndjsonFormatter,
  markdown: markdownFormatter,
  sqlInsert: sqlInsertFormatter,
};

/** A formatter for streaming batches of rows. */
export function createFormatter(format: RowFormat, options: FormatOptions): RowFormatter {
  return FORMATTERS[format](options);
}

/** Formats all `rows` at once. */
export function formatRows(format: RowFormat, options: FormatOptions & { rows: CellValue[][] }): string {
  const formatter = createFormatter(format, options);
  return formatter.begin() + formatter.rows(options.rows) + formatter.end();
}
