import type { CellValue } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';

export type RowFormat = 'tsv' | 'csv' | 'json' | 'markdown' | 'sqlInsert';

export interface FormatOptions {
  /** Column names, in row order. */
  columns: string[];
  includeHeaders: boolean;
  /** For sqlInsert; default 'result'. */
  tableName?: string;
  /** For sqlInsert: the engine's identifier and literal quoting. Without it, standard SQL. */
  dialect?: Pick<Dialect, 'quoteIdentifier' | 'literal'>;
}

/** Formats rows in batches: begin() + rows(batch)… + end() is the whole text. */
export interface RowFormatter {
  begin(): string;
  rows(rows: CellValue[][]): string;
  end(): string;
}

/** A formatter writing `head` lines and then one line per row, separated by LF, with no trailing newline. */
export function lineFormatter(head: string[], line: (row: CellValue[]) => string): RowFormatter {
  let lines = head.length;
  return {
    begin: () => head.join('\n'),
    rows(rows) {
      let text = '';
      for (const row of rows) text += (lines++ === 0 ? '' : '\n') + line(row);
      return text;
    },
    end: () => '',
  };
}
