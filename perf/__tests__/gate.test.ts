import { describe, expect, it } from 'vitest';

import { BUDGETS, FACTORS, budgetFor } from '../budgets.ts';
import { evaluateMetric, summarize, thresholdFor } from '../gate.ts';
import type { BenchOutcome, MetricBudget } from '../types.ts';

const coldStart = budgetFor('PERF-1').metrics[0] as MetricBudget; // ≤ 2000 ms
const fps = budgetFor('PERF-5').metrics.find((metric) => metric.key === 'fps') as MetricBudget; // ≥ 55
const rows = budgetFor('PERF-8').metrics[0] as MetricBudget; // ≥ 50,000 rows/s
const installer = budgetFor('PERF-9').metrics[0] as MetricBudget;

describe('budgets', () => {
  it('has PERF-1 to PERF-9 with the 00 §6 numbers', () => {
    expect(BUDGETS.map((budget) => budget.id)).toEqual([
      'PERF-1',
      'PERF-2',
      'PERF-3',
      'PERF-4',
      'PERF-5',
      'PERF-6',
      'PERF-7',
      'PERF-8',
      'PERF-9',
    ]);
    expect(coldStart).toMatchObject({ budget: 2000, unit: 'ms', direction: 'lower' });
    // PERF-2: the private footprint is gated; the working set is reported only (00 §6, 2026-10-13).
    expect(budgetFor('PERF-2').metrics).toMatchObject([
      { key: 'value', budget: 200, unit: 'MB', direction: 'lower', gated: true },
      { key: 'working-set', unit: 'MB', direction: 'lower', gated: false },
    ]);
    expect(budgetFor('PERF-3').metrics[0]).toMatchObject({ budget: 100, unit: 'ms' });
    expect(budgetFor('PERF-4').metrics[0]).toMatchObject({ budget: 300, unit: 'ms' });
    expect(fps).toMatchObject({ budget: 55, direction: 'higher' });
    expect(budgetFor('PERF-5').metrics.find((metric) => metric.key === 'longest-task')).toMatchObject({
      budget: 50,
      direction: 'lower',
    });
    expect(budgetFor('PERF-6').metrics[0]).toMatchObject({ budget: 400, unit: 'MB' });
    expect(budgetFor('PERF-7').metrics[0]).toMatchObject({ budget: 100, unit: 'ms' });
    expect(rows).toMatchObject({ budget: 50_000, direction: 'higher' });
    expect(installer).toMatchObject({ budget: 150, gated: false });
  });

  it('uses the 04 §6 starting factors', () => {
    expect(FACTORS).toEqual({ macos: 1.0, linux: 1.25, windows: 1.5 });
  });
});

describe('thresholdFor', () => {
  it('scales a lower-is-better budget up by the factor', () => {
    expect(thresholdFor(coldStart, 'linux')).toBe(2500);
    expect(thresholdFor(coldStart, 'windows')).toBe(3000);
    expect(thresholdFor(coldStart, 'macos')).toBe(2000);
  });

  it('scales a higher-is-better budget down by the factor', () => {
    expect(thresholdFor(fps, 'linux')).toBe(44);
    expect(thresholdFor(rows, 'windows')).toBeCloseTo(33_333.33, 1);
  });
});

describe('evaluateMetric', () => {
  it('passes within budget and without a baseline', () => {
    expect(evaluateMetric(coldStart, [1500, 1600, 1700, 1800, 1900], 'macos', null)).toMatchObject({
      median: 1700,
      p95: 1900,
      threshold: 2000,
      verdict: 'pass',
      failures: [],
      baseline: null,
      delta: null,
    });
  });

  it('fails a median above budget × factor', () => {
    expect(evaluateMetric(coldStart, [2100, 2100, 2100, 2100, 2100], 'macos', null)).toMatchObject({
      verdict: 'fail',
      failures: ['budget'],
    });
  });

  it('passes the same median within the Linux factor', () => {
    expect(evaluateMetric(coldStart, [2100, 2100, 2100, 2100, 2100], 'linux', null).verdict).toBe('pass');
  });

  it('gates on the median, not on one slow sample', () => {
    expect(evaluateMetric(coldStart, [1000, 1000, 1000, 1000, 9000], 'macos', null).verdict).toBe('pass');
  });

  it('fails a regression of more than 15% against the baseline', () => {
    const result = evaluateMetric(coldStart, [1200, 1200, 1200, 1200, 1200], 'macos', 1000);
    expect(result).toMatchObject({ verdict: 'fail', failures: ['regression'], baseline: 1000 });
    expect(result.delta).toBeCloseTo(0.2);
  });

  it('allows a regression of exactly 15%', () => {
    expect(evaluateMetric(coldStart, [1150, 1150, 1150, 1150, 1150], 'macos', 1000).verdict).toBe('pass');
  });

  it('reports both failures together', () => {
    expect(evaluateMetric(coldStart, [2500, 2500, 2500, 2500, 2500], 'macos', 1000).failures).toEqual([
      'budget',
      'regression',
    ]);
  });

  it('ignores a regression smaller than the metric’s noise floor', () => {
    const noisy: MetricBudget = { ...coldStart, noise: 10 };
    expect(evaluateMetric(noisy, [8, 8, 8, 8, 8], 'macos', 2).verdict).toBe('pass');
    expect(evaluateMetric(noisy, [30, 30, 30, 30, 30], 'macos', 2).verdict).toBe('fail');
  });

  it('inverts the checks for higher-is-better metrics', () => {
    expect(evaluateMetric(fps, [60, 60, 60, 60, 60], 'macos', null).verdict).toBe('pass');
    expect(evaluateMetric(fps, [50, 50, 50, 50, 50], 'macos', null).failures).toEqual(['budget']);
    expect(evaluateMetric(rows, [80_000, 80_000, 80_000, 80_000, 80_000], 'macos', 100_000).failures).toEqual(
      ['regression'],
    );
    expect(evaluateMetric(rows, [90_000, 90_000, 90_000, 90_000, 90_000], 'macos', 100_000).verdict).toBe(
      'pass',
    );
  });

  it('reports PERF-9 but never gates it', () => {
    expect(evaluateMetric(installer, [400, 400, 400, 400, 400], 'macos', 100)).toMatchObject({
      verdict: 'info',
      failures: [],
      median: 400,
    });
  });
});

describe('summarize', () => {
  const outcome = (id: string, values: number[], key = 'value'): BenchOutcome => ({
    id,
    status: 'ok',
    samples: values.map((value) => ({ [key]: value })),
  });

  it('turns outcomes into one result per metric and passes when all pass', () => {
    const summary = summarize([outcome('PERF-1', [1000, 1100, 1200, 1300, 1400])], {
      os: 'macos',
      baselines: null,
    });
    expect(summary.passed).toBe(true);
    expect(summary.results).toEqual([
      expect.objectContaining({ id: 'PERF-1', key: 'value', median: 1200, verdict: 'pass' }),
    ]);
  });

  it('reads the baseline by id and metric key', () => {
    const summary = summarize([outcome('PERF-1', [1300, 1300, 1300, 1300, 1300])], {
      os: 'macos',
      baselines: { 'PERF-1:value': 1000 },
    });
    expect(summary.passed).toBe(false);
    expect(summary.results[0]).toMatchObject({ baseline: 1000, failures: ['regression'] });
  });

  it('keeps a skipped benchmark as skipped, which does not fail the run', () => {
    const summary = summarize([{ id: 'PERF-4', status: 'skipped', reason: 'needs postgres', samples: [] }], {
      os: 'macos',
      baselines: null,
    });
    expect(summary.passed).toBe(true);
    expect(summary.results[0]).toMatchObject({ id: 'PERF-4', verdict: 'skipped', reason: 'needs postgres' });
  });

  it('keeps a benchmark’s own skip as skipped even when the run demands its requirements', () => {
    const summary = summarize(
      [{ id: 'PERF-4', status: 'skipped', reason: 'needs the table browser (WP 2.2)', samples: [] }],
      { os: 'macos', baselines: null, required: ['postgres'] },
    );
    expect(summary.passed).toBe(true);
    expect(summary.results[0]).toMatchObject({ verdict: 'skipped' });
  });

  it('fails a skipped benchmark whose requirement the run demands', () => {
    const summary = summarize(
      [{ id: 'PERF-4', status: 'skipped', reason: 'needs postgres', missing: 'postgres', samples: [] }],
      {
        os: 'macos',
        baselines: null,
        required: ['postgres'],
      },
    );
    expect(summary.passed).toBe(false);
    expect(summary.results[0]).toMatchObject({ verdict: 'error' });
  });

  it('fails a benchmark that errored', () => {
    const summary = summarize([{ id: 'PERF-2', status: 'error', reason: 'boom', samples: [] }], {
      os: 'macos',
      baselines: null,
    });
    expect(summary.passed).toBe(false);
    expect(summary.results[0]).toMatchObject({ verdict: 'error', reason: 'boom' });
  });

  it('adds an injected delay to every millisecond metric (the slowed-build check)', () => {
    const summary = summarize([outcome('PERF-1', [1000, 1000, 1000, 1000, 1000])], {
      os: 'macos',
      baselines: { 'PERF-1:value': 1000 },
      injectDelayMs: 1500,
    });
    expect(summary.results[0]).toMatchObject({ median: 2500, failures: ['budget', 'regression'] });
  });

  it('reports a metric a benchmark did not return as an error', () => {
    const summary = summarize([outcome('PERF-1', [1, 2, 3], 'other')], { os: 'macos', baselines: null });
    expect(summary.results[0]?.verdict).toBe('error');
    expect(summary.results[0]?.reason).toMatch(/value/);
  });
});
