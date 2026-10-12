import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { currentMachine } from './machine.ts';
import {
  baselineFrom,
  DEFAULT_BASELINES_DIR,
  DEFAULT_RESULTS_DIR,
  latestResults,
  mergeBaseline,
} from './runner.ts';
import type { BaselineFile, PerfReport } from './types.ts';

// `pnpm perf:baseline [results.json] [--force]` (WP 3.3): records this OS's baseline from a finished run (the newest
// in test-results/perf-results unless named). The only thing that writes perf/baselines/, and never run
// automatically. It refuses a run whose 1-minute load, at its start or end, was at or above the CPU count unless
// --force.

const args = process.argv.slice(2).filter((arg) => arg !== '--');
const force = args.includes('--force');
const named = args.find((arg) => !arg.startsWith('--'));
const os = currentMachine().os;
const source = named ? path.resolve(named) : latestResults(DEFAULT_RESULTS_DIR, os);
if (!source) throw new Error(`No results for ${os} in ${DEFAULT_RESULTS_DIR}; run "pnpm perf" first.`);

const report = JSON.parse(readFileSync(source, 'utf8')) as PerfReport;
const target = path.join(DEFAULT_BASELINES_DIR, `${report.os}.json`);
const existing = existsSync(target) ? (JSON.parse(readFileSync(target, 'utf8')) as BaselineFile) : null;
const baseline = mergeBaseline(existing, baselineFrom(report, { force }));
mkdirSync(DEFAULT_BASELINES_DIR, { recursive: true });
writeFileSync(target, `${JSON.stringify(baseline, null, 2)}\n`);
console.log(`Wrote ${path.relative(process.cwd(), target)} from ${path.basename(source)}:`);
for (const [key, value] of Object.entries(baseline.medians)) console.log(`  ${key}: ${value}`);
