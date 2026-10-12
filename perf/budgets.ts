import type { OsKey, PerfBudget } from './types.ts';

// The budgets of 00 §6 and the runner factors of 04 §6. CI thresholds are budget × factor (÷ for minimums).

/** Starting factors from 04 §6; provisional until a week of nightly data tunes them (see FACTORS.md). */
export const FACTORS: Record<OsKey, number> = { macos: 1.0, linux: 1.25, windows: 1.5 };

/** A median more than this much worse than the baseline fails (04 §6). */
export const REGRESSION_LIMIT = 0.15;

export const BUDGETS: PerfBudget[] = [
  {
    id: 'PERF-1',
    title: 'Cold start to an interactive welcome view',
    needs: [],
    metrics: [
      {
        key: 'value',
        label: 'Cold start',
        unit: 'ms',
        direction: 'lower',
        budget: 2000,
        gated: true,
        noise: 50,
      },
    ],
  },
  {
    id: 'PERF-2',
    title: 'Idle memory across all processes, one window, one connection',
    needs: [],
    metrics: [
      {
        key: 'value',
        label: 'Idle memory (private footprint)',
        unit: 'MB',
        direction: 'lower',
        // Gated on the private footprint since 2026-10-13 (was the working set: ≤ 300 MB, then 450 for 1.0). The
        // working set counts the shared Electron framework once per process and moves ~140 MB between runs on its
        // own (perf/MEMORY.md, #62).
        budget: 200,
        gated: true,
        noise: 5,
      },
      {
        key: 'working-set',
        label: 'Idle memory (working set, reported)',
        unit: 'MB',
        direction: 'lower',
        budget: 450,
        gated: false,
      },
    ],
  },
  {
    id: 'PERF-3',
    title: 'App overhead from the driver’s first batch to the first rows on screen',
    needs: ['postgres'],
    metrics: [
      {
        key: 'value',
        label: 'First rows overhead',
        unit: 'ms',
        direction: 'lower',
        budget: 100,
        gated: true,
        noise: 15,
      },
    ],
  },
  {
    id: 'PERF-4',
    title: 'Opening a table tab (first page of 1,000 rows, local database)',
    needs: ['postgres'],
    metrics: [
      {
        key: 'value',
        label: 'Table open',
        unit: 'ms',
        direction: 'lower',
        budget: 300,
        gated: true,
        noise: 20,
      },
    ],
  },
  {
    id: 'PERF-5',
    title: 'Scrolling a 1,000,000 × 20 result for 10 s',
    needs: ['postgres'],
    metrics: [
      {
        key: 'fps',
        label: 'Scroll frame rate',
        unit: 'fps',
        direction: 'higher',
        budget: 55,
        gated: true,
        noise: 2,
      },
      {
        key: 'longest-task',
        label: 'Longest main-thread task',
        unit: 'ms',
        direction: 'lower',
        budget: 50,
        gated: true,
        noise: 10,
      },
    ],
  },
  {
    id: 'PERF-6',
    title: 'Core memory while holding a 1,000,000-row result',
    needs: ['postgres'],
    metrics: [
      {
        key: 'value',
        label: 'Core memory',
        unit: 'MB',
        direction: 'lower',
        budget: 400,
        gated: true,
        noise: 10,
      },
    ],
  },
  {
    id: 'PERF-7',
    title: 'Renderer input latency while 1,000,000 rows stream in (p95)',
    needs: ['postgres'],
    metrics: [
      {
        key: 'value',
        label: 'Input latency p95',
        unit: 'ms',
        direction: 'lower',
        budget: 100,
        gated: true,
        noise: 10,
      },
    ],
  },
  {
    id: 'PERF-8',
    title: 'Exporting 1,000,000 × 10 rows to CSV from a local Postgres',
    needs: ['postgres'],
    metrics: [
      {
        key: 'value',
        label: 'CSV export',
        unit: 'rows/s',
        direction: 'higher',
        budget: 50_000,
        gated: true,
        noise: 1000,
      },
    ],
  },
  {
    id: 'PERF-9',
    title: 'Installer size (tracked, target ≤ 150 MB; not a release gate)',
    needs: ['packaged'],
    metrics: [
      { key: 'value', label: 'Largest installer', unit: 'MB', direction: 'lower', budget: 150, gated: false },
    ],
  },
];

export function budgetFor(id: string): PerfBudget {
  const budget = BUDGETS.find((candidate) => candidate.id === id);
  if (!budget) throw new Error(`No budget "${id}"; known: ${BUDGETS.map((b) => b.id).join(', ')}.`);
  return budget;
}
