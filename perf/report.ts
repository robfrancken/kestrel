import type { MetricResult, OsKey, PerfReport } from './types.ts';

// The run's report: JSON for machines (and `pnpm perf:baseline`), Markdown for people (the CI artifact and the
// PR comment).

const number = (value: number): string =>
  value.toLocaleString('en', { maximumFractionDigits: Math.abs(value) >= 100 ? 0 : 1 });

const withUnit = (value: number | null, unit: string): string =>
  value === null ? '–' : `${number(value)} ${unit}`;

function verdictText(result: MetricResult): string {
  switch (result.verdict) {
    case 'pass':
      return '✅ pass';
    case 'fail':
      return `❌ ${result.failures.join(' + ')}`;
    case 'info':
      return 'ℹ️ tracked';
    case 'skipped':
      return `⏭ skipped: ${result.reason ?? ''}`;
    case 'error':
      return `💥 error: ${result.reason ?? ''}`;
  }
}

function budgetText(result: MetricResult): string {
  const sign = result.direction === 'lower' ? '≤' : '≥';
  const scaled = result.threshold !== result.budget ? ` (× factor: ${number(result.threshold)})` : '';
  return `${sign} ${number(result.budget)} ${result.unit}${scaled}`;
}

const deltaText = (delta: number | null): string =>
  delta === null ? '–' : `${delta >= 0 ? '+' : ''}${(delta * 100).toFixed(1)}%`;

const loadText = (load: readonly number[]): string => load.map((value) => value.toFixed(2)).join(' / ');

export function renderMarkdown(report: PerfReport): string {
  const lines = [
    `## Performance budgets: ${report.passed ? 'passed' : 'FAILED'}`,
    '',
    `${report.os} (${report.platform} ${report.arch}), ${report.cpu} × ${report.cpus}, ${report.app} app, ` +
      `commit ${report.commit}, ${report.runs} run(s) per benchmark, runner factor ${report.factor}.`,
    `Load average (1 / 5 / 15 min): ${loadText(report.load.start)} at the start, ${loadText(report.load.end)} at the end.`,
    ...(report.injectedDelayMs > 0
      ? [`**Slowed-build check:** ${report.injectedDelayMs} ms added to every millisecond metric.`]
      : []),
    '',
    '| ID | Metric | Budget | Median | p95 | Baseline | Delta | Verdict |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...report.results.map(
      (result) =>
        `| ${result.id} | ${result.label} | ${budgetText(result)} | ${withUnit(result.median, result.unit)} | ` +
        `${withUnit(result.p95, result.unit)} | ${withUnit(result.baseline, result.unit)} | ${deltaText(result.delta)} | ` +
        `${verdictText(result)} |`,
    ),
    '',
  ];
  return lines.join('\n');
}

export function toJson(report: PerfReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

/** `<os>-<ISO timestamp>` with `:` and `.` replaced, so the name is valid on Windows too. */
export function resultsFileName(os: OsKey, date: Date): string {
  return `${os}-${date.toISOString().replace(/[:.]/g, '-')}`;
}
