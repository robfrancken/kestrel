import type { CellValue } from '@suite/contracts';

import { textOf } from './text';
import { lineFormatter, type FormatOptions, type RowFormatter } from './types';

// A GitHub-flavoured Markdown table. A table can't render without its header row, so it is always written.
// Pipes are escaped and line breaks become <br>.

const cell = (text: string): string => text.replaceAll('|', '\\|').replace(/\r\n|\r|\n/g, '<br>');
const line = (cells: string[]): string => `| ${cells.join(' | ')} |`;

export function markdownFormatter(options: FormatOptions): RowFormatter {
  return lineFormatter(
    [line(options.columns.map(cell)), line(options.columns.map(() => '---'))],
    (row: CellValue[]) => line(row.map((v) => cell(textOf(v)))),
  );
}
