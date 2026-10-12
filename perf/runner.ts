import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { BUDGETS, FACTORS } from './budgets.ts';
import { summarize } from './gate.ts';
import { renderMarkdown, resultsFileName, toJson } from './report.ts';
import type { BaselineFile, BenchOutcome, Machine, OsKey, PerfReport } from './types.ts';

// The runner (WP 3.3): runs each selected benchmark N times through the harness, gates the samples and writes
// test-results/perf-results/<os>-<timestamp>.json and .md. It never writes perf/baselines/: only `pnpm perf:baseline` does.

export interface RunOptions {
  /** Benchmark ids to run, or null for all. */
  only: string[] | null;
  runs: number;
  /** PERF_REQUIRE: requirements whose absence fails the run instead of skipping (CI sets `postgres`). */
  required: string[];
  /** PERF_INJECT_DELAY_MS: the slowed-build check (acceptance criterion 2). */
  injectDelayMs: number;
  /** E2E_PACKAGED=1 measures the packaged app, as 04 §6 asks for PERF-1. */
  app: 'built' | 'packaged';
  resultsDir: string;
  baselinesDir: string;
}

export interface RunDeps {
  machine: Machine;
  now: () => Date;
  runBenchmarks: (ids: string[], runs: number) => Promise<BenchOutcome[]>;
}

const PERF_DIR = import.meta.dirname;
export const DEFAULT_RESULTS_DIR = path.join(PERF_DIR, '..', 'test-results', 'perf-results');
export const DEFAULT_BASELINES_DIR = path.join(PERF_DIR, 'baselines');

function flag(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

export function parseArgs(argv: readonly string[], env: Record<string, string | undefined>): RunOptions {
  const known = new Set(BUDGETS.map((budget) => budget.id));
  const onlyArg = flag(argv, '--only');
  const only = onlyArg ? onlyArg.split(',').map((id) => id.trim().toUpperCase()) : null;
  for (const id of only ?? [])
    if (!known.has(id)) throw new Error(`Unknown benchmark "${id}"; known: ${[...known].join(', ')}.`);
  const runs = Number(flag(argv, '--runs') ?? '5');
  if (!Number.isInteger(runs) || runs < 1) throw new Error(`--runs must be a whole number ≥ 1.`);
  const injectDelayMs = Number(env['PERF_INJECT_DELAY_MS'] ?? '0');
  if (!Number.isFinite(injectDelayMs) || injectDelayMs < 0)
    throw new Error('PERF_INJECT_DELAY_MS must be a number of milliseconds ≥ 0.');
  return {
    only,
    runs,
    required: (env['PERF_REQUIRE'] ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
    injectDelayMs,
    app: env['E2E_PACKAGED'] === '1' ? 'packaged' : 'built',
    resultsDir: DEFAULT_RESULTS_DIR,
    baselinesDir: DEFAULT_BASELINES_DIR,
  };
}

export function osKey(platform: string): OsKey {
  if (platform === 'darwin') return 'macos';
  if (platform === 'win32') return 'windows';
  return 'linux';
}

export function readBaselines(dir: string, os: OsKey): Record<string, number> | null {
  const file = path.join(dir, `${os}.json`);
  if (!existsSync(file)) return null;
  return (JSON.parse(readFileSync(file, 'utf8')) as BaselineFile).medians;
}

/** Gates outcomes into a report; `pnpm perf:gate` calls this again on a saved run's outcomes. */
export function buildReport(
  outcomes: BenchOutcome[],
  context: {
    machine: Machine;
    options: Pick<RunOptions, 'runs' | 'required' | 'injectDelayMs' | 'app'>;
    baselines: Record<string, number> | null;
    timestamp: string;
    load: PerfReport['load'];
  },
): PerfReport {
  const { machine, options } = context;
  const { results, passed } = summarize(outcomes, {
    os: machine.os,
    baselines: context.baselines,
    required: options.required,
    injectDelayMs: options.injectDelayMs,
  });
  return {
    os: machine.os,
    platform: machine.platform,
    arch: machine.arch,
    cpu: machine.cpu,
    cpus: machine.cpus,
    load: context.load,
    node: machine.node,
    commit: machine.commit,
    app: options.app,
    timestamp: context.timestamp,
    runs: options.runs,
    factor: FACTORS[machine.os],
    injectedDelayMs: options.injectDelayMs,
    passed,
    results,
    outcomes,
  };
}

export async function runPerf(
  options: RunOptions,
  deps: RunDeps,
): Promise<{ report: PerfReport; jsonPath: string; markdownPath: string }> {
  const ids = options.only ?? BUDGETS.map((budget) => budget.id);
  const started = deps.now();
  const loadStart = deps.machine.loadavg();
  const returned = await deps.runBenchmarks(ids, options.runs);
  const outcomes = ids.map(
    (id): BenchOutcome =>
      returned.find((outcome) => outcome.id === id) ?? {
        id,
        status: 'error',
        reason: 'the harness returned nothing for it (see its output above)',
        samples: [],
      },
  );
  const report = buildReport(outcomes, {
    machine: deps.machine,
    options,
    baselines: readBaselines(options.baselinesDir, deps.machine.os),
    timestamp: started.toISOString(),
    load: { start: loadStart, end: deps.machine.loadavg() },
  });
  mkdirSync(options.resultsDir, { recursive: true });
  const base = path.join(options.resultsDir, resultsFileName(deps.machine.os, started));
  writeFileSync(`${base}.json`, toJson(report));
  writeFileSync(`${base}.md`, renderMarkdown(report));
  return { report, jsonPath: `${base}.json`, markdownPath: `${base}.md` };
}

/** The newest test-results/perf-results file for an OS (file names sort by time), or null. */
export function latestResults(dir: string, os: OsKey): string | null {
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir)
    .filter((name) => name.startsWith(`${os}-`) && name.endsWith('.json'))
    .sort();
  const last = files.at(-1);
  return last ? path.join(dir, last) : null;
}

/**
 * A baseline from a run's medians. Refuses a run recorded on a busy machine (1-minute load at or above the CPU
 * count when it started or ended) unless forced, and always refuses a slowed-build run.
 */
export function baselineFrom(report: PerfReport, options: { force?: boolean }): BaselineFile {
  if (report.injectedDelayMs > 0)
    throw new Error(
      'This run had PERF_INJECT_DELAY_MS set; a run with an injected delay is never a baseline.',
    );
  const load = Math.max(report.load.start[0], report.load.end[0]);
  if (load >= report.cpus && !options.force)
    throw new Error(
      `The 1-minute load reached ${load.toFixed(2)} with ${report.cpus} CPUs during this run (start or end); ` +
        'record baselines on a quiet machine, or pass --force.',
    );
  const medians: Record<string, number> = {};
  for (const result of report.results)
    if (
      result.median !== null &&
      (result.verdict === 'pass' || result.verdict === 'fail' || result.verdict === 'info')
    )
      medians[`${result.id}:${result.key}`] = result.median;
  return {
    os: report.os,
    recordedAt: report.timestamp,
    commit: report.commit,
    cpu: report.cpu,
    cpus: report.cpus,
    load: report.load.start,
    runs: report.runs,
    medians,
  };
}

/** A partial run (`--only`) updates its own metrics and keeps the rest of the existing baseline. */
export function mergeBaseline(existing: BaselineFile | null, next: BaselineFile): BaselineFile {
  return existing ? { ...next, medians: { ...existing.medians, ...next.medians } } : next;
}
