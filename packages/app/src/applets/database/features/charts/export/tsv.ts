import type { ChartData } from '@suite/contracts';

import type { PlotInput } from '../plot/layout';
import { tableRows } from '../plot/positions';

// The chart's data as tab-separated text (WP 5.15 plan §2.8): the data table's rows under a header of the x axis and
// each series, with the escapes of results.copy's TSV (the text format of Postgres COPY), so every row stays on one
// line. Numbers are written as they are, never grouped, so a spreadsheet reads them back; a missing value is empty.

const ESCAPES: Record<string, string> = { '\\': '\\\\', '\t': '\\t', '\n': '\\n', '\r': '\\r' };
const field = (text: string): string => text.replace(/[\\\t\n\r]/g, (c) => ESCAPES[c] ?? c);

export function chartTsv(data: ChartData, labels: PlotInput['labels'], locale: string): string {
  const table = tableRows(data, labels, locale);
  // A time keeps the table's text (2026-03-05); a number or a row number is written as itself.
  const raw = data.axis === 'number' || data.axis === 'row';
  const lines = [[labels.x, ...labels.series].map(field).join('\t')];
  for (let k = 0; k < table.count; k++) {
    const row = table.row(k);
    const x = raw && row.at !== null ? String(row.at) : row.label;
    lines.push([field(x), ...row.values.map((v) => (v === null ? '' : String(v)))].join('\t'));
  }
  return lines.join('\n');
}
