import { readFileSync } from 'node:fs';
import path from 'node:path';

import { currentMachine } from './machine.ts';
import { renderMarkdown } from './report.ts';
import {
  buildReport,
  DEFAULT_BASELINES_DIR,
  DEFAULT_RESULTS_DIR,
  latestResults,
  readBaselines,
} from './runner.ts';
import type { PerfReport } from './types.ts';

// `pnpm perf:gate [results.json]` (WP 3.3): gates a finished run again, against today's baselines and factors,
// without re-running the benchmarks. Exit code 1 when it fails.

const named = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
const os = currentMachine().os;
const source = named ? path.resolve(named) : latestResults(DEFAULT_RESULTS_DIR, os);
if (!source) throw new Error(`No results for ${os} in ${DEFAULT_RESULTS_DIR}; run "pnpm perf" first.`);

const saved = JSON.parse(readFileSync(source, 'utf8')) as PerfReport;
const report = buildReport(saved.outcomes, {
  machine: { ...currentMachine(), ...saved, loadavg: () => saved.load.start },
  options: {
    runs: saved.runs,
    required: (process.env['PERF_REQUIRE'] ?? '').split(',').filter(Boolean),
    injectDelayMs: saved.injectedDelayMs,
    app: saved.app,
  },
  baselines: readBaselines(DEFAULT_BASELINES_DIR, saved.os),
  timestamp: saved.timestamp,
  load: saved.load,
});
console.log(renderMarkdown(report));
process.exitCode = report.passed ? 0 : 1;
