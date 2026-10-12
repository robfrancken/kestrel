// Shapes shared by the runner, the gate, the report and the benchmarks (WP 3.3). Erasable TypeScript only: the
// runner runs on Node's built-in type stripping (`node perf/run.ts`).

export type OsKey = 'macos' | 'linux' | 'windows';

/** What a benchmark needs from the machine; without it the benchmark is skipped, and says why. */
export type Requirement = 'postgres' | 'packaged';

export type Direction = 'lower' | 'higher';

export interface MetricBudget {
  /** The metric's key in a sample, e.g. `value`, `fps`. */
  key: string;
  label: string;
  unit: 'ms' | 'MB' | 'fps' | 'rows/s';
  /** `lower`: the budget is a maximum; `higher`: a minimum. */
  direction: Direction;
  budget: number;
  /** false: reported, never gated (PERF-9). */
  gated: boolean;
  /** Regressions smaller than this absolute amount are noise, not regressions. */
  noise?: number;
}

export interface PerfBudget {
  id: string;
  title: string;
  needs: Requirement[];
  metrics: MetricBudget[];
}

/** One run of a benchmark: metric key → value. */
export type Sample = Record<string, number>;

export interface BenchOutcome {
  id: string;
  status: 'ok' | 'skipped' | 'error';
  reason?: string;
  /** The requirement whose absence skipped it; a benchmark's own skips (e.g. a feature not on main) have none. */
  missing?: Requirement;
  samples: Sample[];
  /** Anything else a run wants in the report (trace paths, file sizes, counts). */
  details?: unknown[];
}

export type Verdict = 'pass' | 'fail' | 'info' | 'skipped' | 'error';
export type Failure = 'budget' | 'regression';

export interface MetricResult {
  id: string;
  key: string;
  label: string;
  unit: MetricBudget['unit'];
  direction: Direction;
  gated: boolean;
  budget: number;
  /** The budget scaled by the runner factor: what the gate compares the median with. */
  threshold: number;
  samples: number[];
  median: number | null;
  p95: number | null;
  baseline: number | null;
  /** (median − baseline) / baseline. */
  delta: number | null;
  verdict: Verdict;
  failures: Failure[];
  reason?: string;
}

export type LoadAverage = [number, number, number];

export interface PerfReport {
  os: OsKey;
  platform: string;
  arch: string;
  cpu: string;
  cpus: number;
  /** `os.loadavg()` when the run started and ended. */
  load: { start: LoadAverage; end: LoadAverage };
  node: string;
  commit: string;
  app: 'built' | 'packaged';
  timestamp: string;
  runs: number;
  factor: number;
  injectedDelayMs: number;
  passed: boolean;
  results: MetricResult[];
  /** What the benchmarks returned, so `pnpm perf:gate` can gate the run again (new baselines or factors). */
  outcomes: BenchOutcome[];
}

/** The machine a run happens on. */
export interface Machine {
  os: OsKey;
  platform: string;
  arch: string;
  cpu: string;
  cpus: number;
  node: string;
  commit: string;
  loadavg: () => LoadAverage;
}

/** `perf/baselines/<os>.json`: medians by `<id>:<metric key>`, plus where they were recorded. */
export interface BaselineFile {
  os: OsKey;
  recordedAt: string;
  commit: string;
  cpu: string;
  cpus: number;
  load: LoadAverage;
  runs: number;
  medians: Record<string, number>;
}
