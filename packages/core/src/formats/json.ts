import type { CellValue } from '@suite/contracts';

import { jsonValue } from './text';
import type { FormatOptions, RowFormatter } from './types';

// A JSON array of objects keyed by column name. Headers don't apply. The copy layout puts one object per line;
// exports choose a compact array (`pretty: false`) or indented objects (`pretty: true`).

const objectOf = (columns: string[], row: CellValue[]): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  columns.forEach((name, i) => {
    out[name] = jsonValue(row[i] ?? null);
  });
  return out;
};

export function jsonFormatter(options: FormatOptions): RowFormatter {
  const nl = options.newline ?? '\n';
  const { pretty } = options;
  let count = 0;
  const object = (row: CellValue[]): string => {
    const value = objectOf(options.columns, row);
    if (pretty !== true) return JSON.stringify(value);
    return JSON.stringify(value, null, 2).replaceAll('\n', `${nl}  `);
  };
  const separator = pretty === false ? ',' : `,${nl}  `;
  const first = pretty === false ? '' : `${nl}  `;
  return {
    begin: () => '[',
    rows: (rows) =>
      rows
        .map((row) => {
          const text = `${count === 0 ? first : separator}${object(row)}`;
          count++;
          return text;
        })
        .join(''),
    end: () => (count === 0 || pretty === false ? ']' : `${nl}]`),
  };
}

/** Newline-delimited JSON: one compact object per line. */
export function ndjsonFormatter(options: FormatOptions): RowFormatter {
  const nl = options.newline ?? '\n';
  let count = 0;
  return {
    begin: () => '',
    rows: (rows) =>
      rows
        .map((row) => `${count++ === 0 ? '' : nl}${JSON.stringify(objectOf(options.columns, row))}`)
        .join(''),
    end: () => '',
  };
}
