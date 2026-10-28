import type { CellValue } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';

export type RowFormat = 'tsv' | 'csv' | 'json' | 'ndjson' | 'markdown' | 'sqlInsert';

export interface FormatOptions {
  /** Column names, in row order. */
  columns: string[];
  includeHeaders: boolean;
  /** For sqlInsert; default 'result'. */
  tableName?: string;
  /** For sqlInsert: the engine's identifier and literal quoting. Without it, standard SQL. */
  dialect?: Pick<Dialect, 'quoteIdentifier' | 'literal'>;
  // Export options (WP 2.5). Left out, each format keeps its copy layout.
  /** csv and tsv: the field separator; default ',' and tab. */
  delimiter?: string;
  /** csv: the quote character; default '"'. */
  quote?: string;
  /** csv: what escapes a quote (or itself) inside a quoted field; default the quote, which doubles it. */
  escape?: string;
  /** csv and tsv: how NULL is written; default empty. Set, a CSV text equal to it is quoted to stay distinct. */
  nullText?: string;
  /** Line separator; default LF. */
  newline?: '\n' | '\r\n';
  /** json: true indents every object; false writes one compact line. Left out, one object per line. */
  pretty?: boolean;
  /** sqlInsert: rows per INSERT statement; default 1. */
  rowsPerInsert?: number;
  /** sqlInsert: a `GO` line after every this many statements and after the last, for T-SQL batches; default none. */
  statementsPerBatch?: number;
}

/** Formats rows in batches: begin() + rows(batch)… + end() is the whole text. */
export interface RowFormatter {
  begin(): string;
  rows(rows: CellValue[][]): string;
  end(): string;
}

/** A formatter writing `head` lines and then one line per row, separated by `newline`, with no trailing newline. */
export function lineFormatter(
  head: string[],
  line: (row: CellValue[]) => string,
  newline = '\n',
): RowFormatter {
  let lines = head.length;
  return {
    begin: () => head.join(newline),
    rows(rows) {
      let text = '';
      for (const row of rows) text += (lines++ === 0 ? '' : newline) + line(row);
      return text;
    },
    end: () => '',
  };
}
