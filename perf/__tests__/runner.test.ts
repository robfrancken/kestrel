import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  baselineFrom,
  latestResults,
  mergeBaseline,
  osKey,
  parseArgs,
  readBaselines,
  runPerf,
} from '../runner.ts';
import type { BenchOutcome, Machine, PerfReport } from '../types.ts';

const machine: Machine = {
  os: 'macos',
  platform: 'darwin',
  arch: 'arm64',
  cpu: 'Apple M1',
  cpus: 8,
  node: 'v24.0.0',
  commit: 'abc1234',
  loadavg: () => [1, 1, 1],
};

const ok = (id: string, value: number): BenchOutcome => ({
  id,
  status: 'ok',
  samples: [1, 2, 3, 4, 5].map(() => ({ value })),
});

describe('parseArgs', () => {
  it('runs every benchmark 5 times by default', () => {
    expect(parseArgs([], {})).toMatchObject({
      only: null,
      runs: 5,
      required: [],
      injectDelayMs: 0,
      app: 'built',
    });
  });

  it('reads --only, --runs, PERF_REQUIRE, PERF_INJECT_DELAY_MS and E2E_PACKAGED', () => {
    expect(
      parseArgs(['--', '--only', 'PERF-4,perf-8', '--runs', '1'], {
        PERF_REQUIRE: 'postgres',
        PERF_INJECT_DELAY_MS: '500',
        E2E_PACKAGED: '1',
      }),
    ).toMatchObject({
      only: ['PERF-4', 'PERF-8'],
      runs: 1,
      required: ['postgres'],
      injectDelayMs: 500,
      app: 'packaged',
    });
  });

  it('rejects an unknown benchmark id', () => {
    expect(() => parseArgs(['--only', 'PERF-42'], {})).toThrow(/PERF-42/);
  });

  it('rejects a run count below 1', () => {
    expect(() => parseArgs(['--runs', '0'], {})).toThrow(/runs/);
  });
});

describe('osKey', () => {
  it('maps Node platforms to baseline names', () => {
    expect(osKey('darwin')).toBe('macos');
    expect(osKey('linux')).toBe('linux');
    expect(osKey('win32')).toBe('windows');
  });
});

describe('runPerf', () => {
  const dirs = () => {
    const root = mkdtempSync(path.join(tmpdir(), 'perf-runner-'));
    return { resultsDir: path.join(root, 'results'), baselinesDir: path.join(root, 'baselines') };
  };

  it('runs the selected benchmarks, gates them against the baseline and writes JSON and Markdown', async () => {
    const { resultsDir, baselinesDir } = dirs();
    const asked: { ids: string[]; runs: number }[] = [];
    const { report, jsonPath, markdownPath } = await runPerf(
      { ...parseArgs(['--only', 'PERF-1'], {}), resultsDir, baselinesDir },
      {
        machine,
        now: () => new Date('2026-10-12T10:00:00.000Z'),
        runBenchmarks: (ids, runs) => {
          asked.push({ ids, runs });
          return Promise.resolve([ok('PERF-1', 1000)]);
        },
      },
    );
    expect(asked).toEqual([{ ids: ['PERF-1'], runs: 5 }]);
    expect(report).toMatchObject({ os: 'macos', cpu: 'Apple M1', load: { start: [1, 1, 1] }, passed: true });
    expect(path.basename(jsonPath)).toBe('macos-2026-10-12T10-00-00-000Z.json');
    expect((JSON.parse(readFileSync(jsonPath, 'utf8')) as PerfReport).results[0]).toMatchObject({
      median: 1000,
    });
    expect(readFileSync(markdownPath, 'utf8')).toContain('| PERF-1 |');
  });

  it('never writes the baselines', async () => {
    const { resultsDir, baselinesDir } = dirs();
    await runPerf(
      { ...parseArgs([], {}), resultsDir, baselinesDir },
      { machine, now: () => new Date(), runBenchmarks: () => Promise.resolve([ok('PERF-1', 1000)]) },
    );
    expect(existsSync(baselinesDir)).toBe(false);
  });

  it('fails the gate against a committed baseline', async () => {
    const { resultsDir, baselinesDir } = dirs();
    await runPerf(
      { ...parseArgs([], {}), resultsDir, baselinesDir },
      { machine, now: () => new Date(), runBenchmarks: () => Promise.resolve([ok('PERF-1', 1000)]) },
    );
    const { mkdirSync } = await import('node:fs');
    mkdirSync(baselinesDir, { recursive: true });
    writeFileSync(
      path.join(baselinesDir, 'macos.json'),
      JSON.stringify({ os: 'macos', medians: { 'PERF-1:value': 500 } }),
    );
    const { report } = await runPerf(
      { ...parseArgs([], {}), resultsDir, baselinesDir },
      { machine, now: () => new Date(), runBenchmarks: () => Promise.resolve([ok('PERF-1', 1000)]) },
    );
    expect(report.passed).toBe(false);
    expect(report.results[0]?.failures).toEqual(['regression']);
  });

  it('reports a benchmark the harness never answered for as an error', async () => {
    const { resultsDir, baselinesDir } = dirs();
    const { report } = await runPerf(
      { ...parseArgs(['--only', 'PERF-1,PERF-2'], {}), resultsDir, baselinesDir },
      { machine, now: () => new Date(), runBenchmarks: () => Promise.resolve([ok('PERF-1', 1000)]) },
    );
    expect(report.results.map((result) => [result.id, result.verdict])).toEqual([
      ['PERF-1', 'pass'],
      // One row per metric: PERF-2's footprint and its working set.
      ['PERF-2', 'error'],
      ['PERF-2', 'error'],
    ]);
  });
});

describe('baselines', () => {
  const report = (load: [number, number, number]): PerfReport => ({
    os: 'macos',
    platform: 'darwin',
    arch: 'arm64',
    cpu: 'Apple M1',
    cpus: 8,
    load: { start: load, end: [...load] },
    node: 'v24',
    commit: 'abc1234',
    app: 'built',
    timestamp: '2026-10-12T10:00:00.000Z',
    runs: 5,
    factor: 1,
    injectedDelayMs: 0,
    passed: true,
    results: [
      { id: 'PERF-1', key: 'value', median: 1000, verdict: 'pass' },
      { id: 'PERF-4', key: 'value', median: null, verdict: 'skipped' },
      { id: 'PERF-9', key: 'value', median: 120, verdict: 'info' },
    ] as PerfReport['results'],
    outcomes: [],
  });

  it('records the medians of measured metrics', () => {
    expect(baselineFrom(report([1, 1, 1]), {})).toMatchObject({
      os: 'macos',
      commit: 'abc1234',
      load: [1, 1, 1],
      medians: { 'PERF-1:value': 1000, 'PERF-9:value': 120 },
    });
  });

  it('refuses a run recorded while the 1-minute load was at or above the CPU count', () => {
    expect(() => baselineFrom(report([9, 1, 1]), {})).toThrow(/load/);
    expect(baselineFrom(report([9, 1, 1]), { force: true }).medians['PERF-1:value']).toBe(1000);
  });

  it('also refuses a run whose load rose to the CPU count by its end', () => {
    const busyEnd = report([1, 1, 1]);
    busyEnd.load.end = [12, 4, 2];
    expect(() => baselineFrom(busyEnd, {})).toThrow(/load/);
  });

  it('refuses a slowed-build run', () => {
    expect(() => baselineFrom({ ...report([1, 1, 1]), injectedDelayMs: 500 }, {})).toThrow(/delay/);
  });

  it('merges into the existing baseline, keeping metrics this run did not measure', () => {
    const merged = mergeBaseline(
      { ...baselineFrom(report([1, 1, 1]), {}), medians: { 'PERF-8:value': 60_000, 'PERF-1:value': 900 } },
      baselineFrom(report([1, 1, 1]), {}),
    );
    expect(merged.medians).toEqual({ 'PERF-8:value': 60_000, 'PERF-1:value': 1000, 'PERF-9:value': 120 });
  });

  it('reads a missing baseline as null', () => {
    expect(readBaselines(mkdtempSync(path.join(tmpdir(), 'perf-b-')), 'linux')).toBeNull();
  });

  it('finds the newest results file for an OS', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'perf-r-'));
    for (const name of [
      'macos-2026-10-01T00-00-00-000Z',
      'macos-2026-10-12T00-00-00-000Z',
      'linux-2026-10-20T00-00-00-000Z',
    ])
      writeFileSync(path.join(dir, `${name}.json`), '{}');
    expect(path.basename(latestResults(dir, 'macos') ?? '')).toBe('macos-2026-10-12T00-00-00-000Z.json');
    expect(latestResults(dir, 'windows')).toBeNull();
    expect(readdirSync(dir)).toHaveLength(3);
  });
});
