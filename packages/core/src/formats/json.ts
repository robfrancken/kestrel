import type { CellValue } from '@suite/contracts';

import { jsonValue } from './text';
import type { FormatOptions, RowFormatter } from './types';

// A JSON array of objects keyed by column name, one object per line. Headers don't apply.

export function jsonFormatter(options: FormatOptions): RowFormatter {
  let count = 0;
  const object = (row: CellValue[]): string => {
    const out: Record<string, unknown> = {};
    options.columns.forEach((name, i) => {
      out[name] = jsonValue(row[i] ?? null);
    });
    return JSON.stringify(out);
  };
  return {
    begin: () => '[',
    rows: (rows) =>
      rows
        .map((row) => {
          const text = `${count === 0 ? '\n' : ',\n'}  ${object(row)}`;
          count++;
          return text;
        })
        .join(''),
    end: () => (count === 0 ? ']' : '\n]'),
  };
}
