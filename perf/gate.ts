import { budgetFor, FACTORS, REGRESSION_LIMIT } from './budgets.ts';
import { median, percentile } from './stats.ts';
import type { BenchOutcome, Failure, MetricBudget, MetricResult, OsKey } from './types.ts';

// The gate (04 §6): a median fails when it is past budget × runner factor, or more than 15% worse than the
// baseline in perf/baselines/<os>.json. "Worse" is higher for times and sizes, lower for fps and rows/s.

/** The budget the gate applies on this OS: scaled up for maximums, down for minimums. */
export function thresholdFor(metric: MetricBudget, os: OsKey): number {
  const factor = FACTORS[os];
  return metric.direction === 'lower' ? metric.budget * factor : metric.budget / factor;
}

export function evaluateMetric(
  metric: MetricBudget,
  samples: readonly number[],
  os: OsKey,
  baseline: number | null,
): Omit<MetricResult, 'id'> {
  const threshold = thresholdFor(metric, os);
  const mid = median(samples);
  const failures: Failure[] = [];
  const lower = metric.direction === 'lower';
  if (lower ? mid > threshold : mid < threshold) failures.push('budget');
  let delta: number | null = null;
  if (baseline !== null) {
    delta = baseline === 0 ? null : (mid - baseline) / baseline;
    const worseBy = lower ? mid - baseline : baseline - mid;
    const limit = baseline * REGRESSION_LIMIT;
    if (worseBy > limit && worseBy > (metric.noise ?? 0)) failures.push('regression');
  }
  return {
    key: metric.key,
    label: metric.label,
    unit: metric.unit,
    direction: metric.direction,
    gated: metric.gated,
    budget: metric.budget,
    threshold,
    samples: [...samples],
    median: mid,
    p95: percentile(samples, 95),
    baseline,
    delta,
    verdict: !metric.gated ? 'info' : failures.length > 0 ? 'fail' : 'pass',
    failures: metric.gated ? failures : [],
  };
}

export interface SummarizeOptions {
  os: OsKey;
  /** Medians by `<id>:<metric key>`, or null when this OS has no baseline yet. */
  baselines: Record<string, number> | null;
  /** Requirements this run demands (PERF_REQUIRE): a benchmark skipped for one of them is an error. */
  required?: string[];
  /**
   * The slowed-build check (WP 3.3 acceptance criterion 2): added to every millisecond metric, as a slower build
   * would be. Read only here, never by product code.
   */
  injectDelayMs?: number;
}

export function summarize(
  outcomes: readonly BenchOutcome[],
  options: SummarizeOptions,
): { results: MetricResult[]; passed: boolean } {
  const results: MetricResult[] = [];
  for (const outcome of outcomes) {
    const budget = budgetFor(outcome.id);
    for (const metric of budget.metrics) {
      const empty = {
        id: outcome.id,
        key: metric.key,
        label: metric.label,
        unit: metric.unit,
        direction: metric.direction,
        gated: metric.gated,
        budget: metric.budget,
        threshold: thresholdFor(metric, options.os),
        samples: [],
        median: null,
        p95: null,
        baseline: options.baselines?.[`${outcome.id}:${metric.key}`] ?? null,
        delta: null,
        failures: [],
      } satisfies Omit<MetricResult, 'verdict'>;
      if (outcome.status !== 'ok') {
        const demanded =
          outcome.missing !== undefined && (options.required?.includes(outcome.missing) ?? false);
        const verdict = outcome.status === 'error' || demanded ? 'error' : 'skipped';
        results.push({ ...empty, verdict, reason: outcome.reason ?? outcome.status });
        continue;
      }
      const values = outcome.samples.map((sample) => sample[metric.key]);
      if (values.length === 0 || values.some((value) => typeof value !== 'number' || Number.isNaN(value))) {
        results.push({
          ...empty,
          verdict: 'error',
          reason: `the benchmark returned no "${metric.key}" value`,
        });
        continue;
      }
      const delay = metric.unit === 'ms' ? (options.injectDelayMs ?? 0) : 0;
      const measured = (values as number[]).map((value) => value + delay);
      results.push({ id: outcome.id, ...evaluateMetric(metric, measured, options.os, empty.baseline) });
    }
  }
  const passed = results.every((result) => result.verdict !== 'fail' && result.verdict !== 'error');
  return { results, passed };
}
