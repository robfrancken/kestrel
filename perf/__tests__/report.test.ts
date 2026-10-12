import { describe, expect, it } from 'vitest';

import { renderMarkdown, resultsFileName, toJson } from '../report.ts';
import type { PerfReport } from '../types.ts';

const report: PerfReport = {
  os: 'macos',
  platform: 'darwin',
  arch: 'arm64',
  cpu: 'Apple M1',
  cpus: 8,
  load: { start: [1.5, 2, 2.5], end: [1.75, 2, 2.5] },
  node: 'v24.0.0',
  commit: 'abc1234',
  app: 'built',
  timestamp: '2026-10-12T10:00:00.000Z',
  runs: 5,
  factor: 1,
  injectedDelayMs: 0,
  passed: false,
  outcomes: [],
  results: [
    {
      id: 'PERF-1',
      key: 'value',
      label: 'Cold start',
      unit: 'ms',
      direction: 'lower',
      gated: true,
      budget: 2000,
      threshold: 2000,
      samples: [1, 2, 3, 4, 5],
      median: 1200,
      p95: 1400,
      baseline: 1000,
      delta: 0.2,
      verdict: 'fail',
      failures: ['regression'],
    },
    {
      id: 'PERF-4',
      key: 'value',
      label: 'Table open',
      unit: 'ms',
      direction: 'lower',
      gated: true,
      budget: 300,
      threshold: 300,
      samples: [],
      median: null,
      p95: null,
      baseline: null,
      delta: null,
      verdict: 'skipped',
      failures: [],
      reason: 'needs postgres',
    },
  ],
};

describe('renderMarkdown', () => {
  const markdown = renderMarkdown(report);

  it('has a table with ID, budget, median, p95, baseline, delta and verdict', () => {
    expect(markdown).toMatch(/\| ID \| Metric \| Budget \| Median \| p95 \| Baseline \| Delta \| Verdict \|/);
  });

  it('writes one row per metric', () => {
    expect(markdown).toMatch(
      /\| PERF-1 \| Cold start \| ≤ 2,000 ms \| 1,200 ms \| 1,400 ms \| 1,000 ms \| \+20\.0% \| ❌ regression \|/,
    );
    expect(markdown).toMatch(
      /\| PERF-4 \| Table open \| ≤ 300 ms \| – \| – \| – \| – \| ⏭ skipped: needs postgres \|/,
    );
  });

  it('names the machine, its load and the overall verdict', () => {
    expect(markdown).toContain('Apple M1');
    expect(markdown).toContain('1.50 / 2.00 / 2.50');
    expect(markdown).toMatch(/FAILED/);
  });
});

describe('toJson', () => {
  it('includes the OS, the CPU and the load average', () => {
    const parsed = JSON.parse(toJson(report)) as PerfReport;
    expect(parsed).toMatchObject({ os: 'macos', cpu: 'Apple M1', cpus: 8, load: { start: [1.5, 2, 2.5] } });
    expect(parsed.results).toHaveLength(2);
  });
});

describe('resultsFileName', () => {
  it('is <os>-<timestamp> without characters Windows rejects', () => {
    expect(resultsFileName('windows', new Date('2026-10-12T10:00:00.123Z'))).toBe(
      'windows-2026-10-12T10-00-00-123Z',
    );
  });
});
