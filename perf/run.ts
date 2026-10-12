import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { currentMachine } from './machine.ts';
import { renderMarkdown } from './report.ts';
import { parseArgs, runPerf } from './runner.ts';
import type { BenchOutcome } from './types.ts';

// `pnpm perf` (WP 3.3): `node perf/run.ts [--only PERF-4,PERF-8] [--runs 5]`. The benchmarks drive the real app
// through Playwright (perf/bench, which reuses the 2.9 harness); this process runs them once per benchmark id,
// collects their samples from a file, gates them and writes test-results/perf-results/. Exit code 1 when the gate
// fails.

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(import.meta.dirname, '..');

/** Runs the Playwright benchmark spec; each benchmark appends its outcome to PERF_OUT as one JSON line. */
function runBenchmarks(ids: string[], runs: number): Promise<BenchOutcome[]> {
  const outDir = mkdtempSync(path.join(tmpdir(), 'suite-perf-'));
  const outFile = path.join(outDir, 'outcomes.jsonl');
  const cli = path.join(path.dirname(require.resolve('@playwright/test/package.json')), 'cli.js');
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [cli, 'test', '--config', path.join('perf', 'bench', 'playwright.config.ts')],
      {
        cwd: repoRoot,
        stdio: 'inherit',
        env: { ...process.env, PERF_IDS: ids.join(','), PERF_RUNS: String(runs), PERF_OUT: outFile },
      },
    );
    child.on('error', reject);
    child.on('exit', () => {
      try {
        const lines = existsSync(outFile) ? readFileSync(outFile, 'utf8').split('\n').filter(Boolean) : [];
        resolve(lines.map((line) => JSON.parse(line) as BenchOutcome));
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      } finally {
        rmSync(outDir, { recursive: true, force: true });
      }
    });
  });
}

const options = parseArgs(process.argv.slice(2), process.env);
const { report, jsonPath, markdownPath } = await runPerf(options, {
  machine: currentMachine(),
  now: () => new Date(),
  runBenchmarks,
});
console.log(`\n${renderMarkdown(report)}`);
console.log(`Results: ${path.relative(repoRoot, jsonPath)}, ${path.relative(repoRoot, markdownPath)}`);
process.exitCode = report.passed ? 0 : 1;
