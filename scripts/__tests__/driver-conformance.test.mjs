import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
  conformanceRun,
  conformanceSummary,
  contractVersion,
  registrySummary,
  runConformance,
  USAGE,
} from '../driver-conformance.mjs';

// `pnpm driver:conformance <path>` (WP 5.1 PR 7, plan §3.8): the arguments are checked here, then Vitest runs
// test/external-drivers/conformance.test.ts with the path and flags in SUITE_DRIVER_* variables, never through a shell.

describe('conformanceRun', () => {
  it('exits 2 with usage when the path is missing', () => {
    expect(conformanceRun([], {})).toEqual({ exitCode: 2, message: USAGE });
    expect(conformanceRun(['--engine', 'csv'], {})).toEqual({ exitCode: 2, message: USAGE });
  });

  it('refuses a --password flag, pointing to SUITE_DRIVER_PASSWORD', () => {
    for (const argv of [
      ['dist', '--password', 'hunter2'],
      ['dist', '--password=hunter2'],
    ]) {
      const refused = conformanceRun(argv, {});
      expect(refused).toMatchObject({ exitCode: 2 });
      expect('message' in refused && refused.message).toMatch(/SUITE_DRIVER_PASSWORD/);
      expect(JSON.stringify(refused)).not.toContain('hunter2');
    }
  });

  it('refuses an unknown flag, a flag without a value and a port that isn’t a number', () => {
    for (const argv of [
      ['dist', '--hots', 'x'],
      ['dist', '--host'],
      ['dist', '--port', 'abc'],
      ['a', 'b'],
      ['dist', '--summary'],
    ])
      expect(conformanceRun(argv, {}), argv.join(' ')).toMatchObject({ exitCode: 2 });
  });

  it('passes the path and flags to Vitest as environment variables', () => {
    const run = conformanceRun(
      ['examples/driver/dist', '--engine', 'csv', '--host=db.test', '--port', '5433', '--user', 'tester'],
      { PATH: '/bin', SUITE_DRIVER_PASSWORD: 'from-env' },
    );
    if (!('command' in run)) throw new Error('expected a run');
    expect(run.command).toBe(process.execPath);
    expect(run.args).toEqual(
      expect.arrayContaining(['--config', 'test/external-drivers/vitest.config.ts', 'conformance.test.ts']),
    );
    expect(run.args).toEqual(expect.arrayContaining(['--reporter=default', '--reporter=json']));
    expect(run.report).toMatch(/report\.json$/);
    expect(run.args).toContain(`--outputFile.json=${run.report}`);
    expect(run.args.join(' ')).not.toContain('db.test');
    expect(run.env).toMatchObject({
      PATH: '/bin',
      SUITE_DRIVER_PATH: path.resolve('examples/driver/dist'),
      SUITE_DRIVER_ENGINE: 'csv',
      SUITE_DRIVER_HOST: 'db.test',
      SUITE_DRIVER_PORT: '5433',
      SUITE_DRIVER_USER: 'tester',
      SUITE_DRIVER_PASSWORD: 'from-env',
    });
  });

  it('clears SUITE_DRIVER_* options the command line didn’t give', () => {
    const run = conformanceRun(['dist'], { SUITE_DRIVER_HOST: 'stale', SUITE_DRIVER_ENGINE: 'old' });
    if (!('env' in run)) throw new Error('expected a run');
    expect(run.env['SUITE_DRIVER_HOST']).toBeUndefined();
    expect(run.env['SUITE_DRIVER_ENGINE']).toBeUndefined();
  });
});

describe('runConformance', () => {
  it('spawns Vitest without a shell and answers its exit code', async () => {
    const run = conformanceRun(['dist'], {});
    if (!('command' in run)) throw new Error('expected a run');
    const spawn = vi.fn(() => ({
      on: (event, cb) => {
        if (event === 'close') setImmediate(() => cb(1, null));
      },
    }));
    await expect(runConformance(run, spawn)).resolves.toBe(1);
    expect(spawn).toHaveBeenCalledWith(
      run.command,
      run.args,
      expect.objectContaining({ shell: false, env: run.env }),
    );
  });
});

describe('conformanceSummary', () => {
  const result = (ancestorTitles, title, status) => ({ ancestorTitles, title, status });
  const SUITE = 'driver conformance: csv (csv)';
  const report = {
    testResults: [
      {
        assertionResults: [
          result(['the runner’s own checks: csv-driver 0.1.0'], 'does the handshake', 'passed'),
          result(['the runner’s own checks: csv-driver 0.1.0'], 'stops on shutdown', 'passed'),
          result([SUITE, 'connect'], 'connects', 'passed'),
          result([SUITE, 'connect'], 'reports the server', 'passed'),
          result([SUITE, 'errors'], 'maps a bad password to AUTH_FAILED', 'failed'),
          result([SUITE, 'errors'], 'maps a syntax error', 'passed'),
          result([SUITE, 'transactions (skipped: CSV files have no transactions)'], 'commits', 'skipped'),
          result([SUITE, 'streaming'], 'streams', 'pending'),
        ],
      },
    ],
  };

  it('gives each group passed, failed or skipped with its reason, and the totals', () => {
    expect(conformanceSummary(report, { driverId: 'csv-driver', version: '0.1.0', engine: 'csv' })).toEqual({
      driverId: 'csv-driver',
      version: '0.1.0',
      engine: 'csv',
      passed: false,
      runner: { passed: 2, failed: 0 },
      groups: {
        connect: { status: 'passed', passed: 2, failed: 0 },
        errors: { status: 'failed', passed: 1, failed: 1 },
        transactions: { status: 'skipped', reason: 'CSV files have no transactions' },
        streaming: { status: 'skipped', reason: null },
      },
      totals: { passed: 5, failed: 1, skipped: 2 },
    });
  });

  it('passes only when the runner’s checks and every group ran without a failure', () => {
    const ok = {
      testResults: [
        { assertionResults: report.testResults[0].assertionResults.filter((r) => r.status !== 'failed') },
      ],
    };
    expect(conformanceSummary(ok, { driverId: 'd', version: '1', engine: 'csv' }).passed).toBe(true);
    expect(
      conformanceSummary({ testResults: [] }, { driverId: 'd', version: '1', engine: 'csv' }).passed,
    ).toBe(false);
  });
});

// WP 5.2 PR 3 (plan §3.7): `--summary <file>` writes the record the driver registry carries for a version, the
// failures included: per engine, the passed groups, each skipped group with its reason, and each failed test.
describe('registrySummary', () => {
  const result = (ancestorTitles, title, status) => ({ ancestorTitles, title, status });
  const SUITE = 'driver conformance: csv (csv)';
  const RUNNER = 'the runner’s own checks: csv-files 0.2.0';
  const meta = {
    suite: '2.48.0',
    ranAt: '2026-11-03T10:00:00.000Z',
    platform: 'linux-x64',
    driver: { id: 'csv-files', version: '0.2.0', manifestSha256: 'a'.repeat(64) },
    engine: 'csv',
  };

  it('groups passed, skipped (with reasons) and failed tests by engine and group, the runner’s checks as one group', () => {
    const report = {
      testResults: [
        {
          assertionResults: [
            result([RUNNER], 'does the handshake', 'passed'),
            result([SUITE, 'connect'], 'connects', 'passed'),
            result([SUITE, 'cancel'], 'cancels within 2 s', 'failed'),
            result([SUITE, 'cancel'], 'cancels a sleep', 'passed'),
            result([SUITE, 'transactions (skipped: CSV files have no transactions)'], 'commits', 'skipped'),
            result([SUITE, 'notices'], 'raises one', 'pending'),
            // A test skipped inside a group that ran isn't the group's skip.
            result([SUITE, 'connect'], 'reads a TLS endpoint', 'skipped'),
          ],
        },
      ],
    };
    expect(registrySummary(report, meta)).toEqual({
      format: 1,
      suite: '2.48.0',
      ranAt: '2026-11-03T10:00:00.000Z',
      platform: 'linux-x64',
      driver: { id: 'csv-files', version: '0.2.0', manifestSha256: 'a'.repeat(64) },
      engines: {
        csv: {
          passed: ['runner', 'connect'],
          skipped: [
            { group: 'transactions', reason: 'CSV files have no transactions' },
            { group: 'notices', reason: 'skipped' },
          ],
          failed: [{ group: 'cancel', test: 'cancels within 2 s' }],
        },
      },
    });
  });

  it('caps names, reasons and tests at 200 characters', () => {
    const long = 'x'.repeat(300);
    const report = {
      testResults: [
        {
          assertionResults: [
            result([SUITE, long], long, 'failed'),
            result([SUITE, `y${long} (skipped: ${long})`], 't', 'skipped'),
          ],
        },
      ],
    };
    const { engines } = registrySummary(report, meta);
    expect(engines.csv.failed[0].group).toHaveLength(200);
    expect(engines.csv.failed[0].test).toHaveLength(200);
    expect(engines.csv.skipped[0].group).toHaveLength(200);
    expect(engines.csv.skipped[0].reason).toHaveLength(200);
  });

  it('reads the suite version from the contract', () => {
    expect(contractVersion()).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
