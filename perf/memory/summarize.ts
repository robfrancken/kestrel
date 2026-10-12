import { readFileSync } from 'node:fs';
import path from 'node:path';

// PERF-2 profiling (#62): the probe's summary.jsonl as Markdown tables, one row per configuration (label): the
// PERF-2 number (working set, summed) and macOS's private footprint, median and range, then each by process type.
//
//   node perf/memory/summarize.ts [summary.jsonl] [labels…]

interface Row {
  label: string;
  totalMb: number;
  footprintMb: number;
  workingSetMb: Record<string, number>;
  footprintByTypeMb: Record<string, number>;
  coreWorkers: number | null;
  loadavg: number[];
}

const file =
  process.argv[2] ?? path.resolve(import.meta.dirname, '../../test-results/perf-memory/summary.jsonl');
const only = process.argv.slice(3);
const rows = readFileSync(file, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line) as Row)
  .filter((row) => only.length === 0 || only.includes(row.label));

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
};
const spread = (values: number[]): string =>
  `${median(values)} (${Math.min(...values)}–${Math.max(...values)})`;

const labels = [...new Set(rows.map((row) => row.label))];
const kinds = ['Browser', 'Tab', 'Core', 'GPU', 'Network'];

console.log(
  '| Configuration | Runs | Working set, MB (PERF-2) | Footprint, MB | Core workers | Load (1 min) |',
);
console.log('| --- | --- | --- | --- | --- | --- |');
for (const label of labels) {
  const group = rows.filter((row) => row.label === label);
  const workers = group.map((row) => row.coreWorkers).filter((value): value is number => value !== null);
  console.log(
    `| ${label} | ${group.length} | ${spread(group.map((row) => row.totalMb))} | ${spread(group.map((row) => row.footprintMb))} | ${workers.length ? spread(workers) : '–'} | ${spread(group.map((row) => Math.round(row.loadavg[0] ?? 0)))} |`,
  );
}

for (const [title, key] of [
  ['Working set by process, median MB', 'workingSetMb'],
  ['Footprint by process, median MB', 'footprintByTypeMb'],
] as const) {
  console.log(`\n${title}:\n`);
  console.log(`| Configuration | ${kinds.join(' | ')} |`);
  console.log(`| --- | ${kinds.map(() => '---').join(' | ')} |`);
  for (const label of labels) {
    const group = rows.filter((row) => row.label === label);
    const cells = kinds.map((kind) => {
      const values = group
        .map((row) => row[key][kind])
        .filter((value): value is number => value !== undefined);
      return values.length ? String(median(values)) : '–';
    });
    console.log(`| ${label} | ${cells.join(' | ')} |`);
  }
}
