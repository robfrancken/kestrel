#!/usr/bin/env node
// `pnpm driver:conformance <path> [--engine <id>] [--host H] [--port P] [--user U] [--summary <file>]` (WP 5.1 PR 7,
// plan §3.8): runs the driver conformance suite against an external driver's folder through the real host. The
// arguments are checked here; Vitest then runs test/external-drivers/conformance.test.ts with them in SUITE_DRIVER_*
// variables, without a shell. The password comes only from SUITE_DRIVER_PASSWORD, so it never shows in a process
// list or shell history. At the end it prints the conformance summary (each group passed, failed or skipped with its
// reason), the record WP 5.2's registry keeps for a driver; `--summary` also writes it to a file as JSON.
import { spawn as spawnChild } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

export const USAGE =
  'Usage: pnpm driver:conformance <driver folder> [--engine <id>] [--host <host>] [--port <port>] [--user <user>] [--summary <file>]\n' +
  'The folder holds suite-driver.json and suite-driver.conformance.json. Give a password in SUITE_DRIVER_PASSWORD.';

/** The flags, each with the variable it becomes; `summary` stays here. */
const FLAGS = /** @type {const} */ ({
  engine: 'SUITE_DRIVER_ENGINE',
  host: 'SUITE_DRIVER_HOST',
  port: 'SUITE_DRIVER_PORT',
  user: 'SUITE_DRIVER_USER',
  summary: null,
});
const VARIABLES = ['SUITE_DRIVER_PATH', ...Object.values(FLAGS)];

/** @param {string} message */
const usage = (message) => ({ exitCode: 2, message: `${message}\n${USAGE}` });

/**
 * The Vitest run for `argv`, or why there is none (exit code 2).
 * @param {readonly string[]} argv
 * @param {NodeJS.ProcessEnv} env
 * @returns {{ exitCode: number, message: string } | ConformanceRun}
 */
export function conformanceRun(argv, env) {
  /** @type {Record<string, string>} */
  const options = {};
  /** @type {string[]} */
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const [name = '', inline] = arg.slice(2).split(/=(.*)/s, 2);
    if (name === 'password')
      return usage(
        '--password isn’t accepted: put the password in the SUITE_DRIVER_PASSWORD variable instead.',
      );
    if (!(name in FLAGS)) return usage(`Unknown option --${name}.`);
    const value = inline ?? argv[++i];
    if (value === undefined || value === '' || (inline === undefined && value.startsWith('--')))
      return usage(`--${name} needs a value.`);
    options[name] = value;
  }
  if (positional.length === 0) return { exitCode: 2, message: USAGE };
  if (positional.length > 1) return usage('Give one driver folder.');
  if (options['port'] !== undefined && !/^\d{1,5}$/.test(options['port']))
    return usage('--port must be a number.');

  const childEnv = { ...env };
  for (const name of VARIABLES) delete childEnv[name];
  childEnv['SUITE_DRIVER_PATH'] = path.resolve(positional[0] ?? '');
  for (const [name, variable] of Object.entries(FLAGS))
    if (variable !== null && options[name] !== undefined) childEnv[variable] = options[name];
  const report = path.join(tmpdir(), `suite-driver-conformance-${randomUUID()}.report.json`);
  return {
    command: process.execPath,
    args: [
      path.join(root, 'node_modules/vitest/vitest.mjs'),
      'run',
      '--config',
      'test/external-drivers/vitest.config.ts',
      '--reporter=default',
      '--reporter=json',
      `--outputFile.json=${report}`,
      'conformance.test.ts',
    ],
    env: childEnv,
    report,
    folder: childEnv['SUITE_DRIVER_PATH'],
    engine: options['engine'] ?? null,
    summary: options['summary'] === undefined ? null : path.resolve(options['summary']),
  };
}

/**
 * @typedef {{ command: string, args: string[], env: NodeJS.ProcessEnv, report: string, folder: string,
 *   engine: string | null, summary: string | null }} ConformanceRun
 * @typedef {{ ancestorTitles: string[], title: string, status: string }} TestResult
 * @typedef {{ status: 'passed' | 'failed', passed: number, failed: number } | { status: 'skipped', reason: string | null }} GroupSummary
 */

const SUITE_TITLE = /^driver conformance: (\S+) \(/;
const RUNNER_TITLE = /^the runner’s own checks/;
const SKIPPED_GROUP = /^(.*) \(skipped: (.*)\)$/s;

/**
 * The conformance summary of a Vitest JSON report: the runner's own checks, each group's outcome, and the totals. It
 * passes only when the runner's checks ran and passed and no group failed.
 * @param {{ testResults: { assertionResults: TestResult[] }[] }} report
 * @param {{ driverId: string, version: string, engine: string }} meta
 */
export function conformanceSummary(report, meta) {
  const runner = { passed: 0, failed: 0 };
  /** @type {Map<string, { passed: number, failed: number, skipped: number, reason: string | null }>} */
  const groups = new Map();
  const totals = { passed: 0, failed: 0, skipped: 0 };
  for (const file of report.testResults)
    for (const result of file.assertionResults) {
      const outcome =
        result.status === 'passed' ? 'passed' : result.status === 'failed' ? 'failed' : 'skipped';
      totals[outcome]++;
      const [top = '', group = ''] = result.ancestorTitles;
      if (RUNNER_TITLE.test(top)) {
        if (outcome !== 'skipped') runner[outcome]++;
        continue;
      }
      if (!SUITE_TITLE.test(top)) continue;
      const skipped = SKIPPED_GROUP.exec(group);
      const name = skipped?.[1] ?? group;
      const entry = groups.get(name) ?? { passed: 0, failed: 0, skipped: 0, reason: skipped?.[2] ?? null };
      entry[outcome]++;
      groups.set(name, entry);
    }
  /** @type {Record<string, GroupSummary>} */
  const summary = {};
  for (const [name, { passed, failed, reason }] of groups)
    summary[name] =
      passed + failed === 0
        ? { status: 'skipped', reason }
        : { status: failed > 0 ? 'failed' : 'passed', passed, failed };
  const passed =
    runner.passed > 0 &&
    runner.failed === 0 &&
    groups.size > 0 &&
    Object.values(summary).every((group) => group.status !== 'failed');
  return { ...meta, passed, runner, groups: summary, totals };
}

/**
 * The summary of a finished run, from its report and the folder's manifest; null when the run left no report.
 * @param {ConformanceRun} run
 */
export function readSummary(run) {
  let report;
  try {
    report = JSON.parse(readFileSync(run.report, 'utf8'));
  } catch {
    return null;
  } finally {
    rmSync(run.report, { force: true });
  }
  /** @type {{ id?: unknown, version?: unknown }} */
  let manifest = {};
  try {
    manifest = JSON.parse(readFileSync(path.join(run.folder, 'suite-driver.json'), 'utf8'));
  } catch {
    // The run itself said what is wrong with the folder.
  }
  const titles = report.testResults.flatMap((/** @type {{ assertionResults: TestResult[] }} */ file) =>
    file.assertionResults.map((result) => result.ancestorTitles[0] ?? ''),
  );
  const engine = titles.map((title) => SUITE_TITLE.exec(title)?.[1]).find(Boolean) ?? run.engine ?? '';
  return conformanceSummary(report, {
    driverId: String(manifest.id ?? ''),
    version: String(manifest.version ?? ''),
    engine,
  });
}

/**
 * Runs Vitest as `run` says, from the repository root and without a shell; resolves with its exit code.
 * @param {Pick<ConformanceRun, 'command' | 'args' | 'env'>} run
 * @param {typeof spawnChild} [spawn]
 * @returns {Promise<number>}
 */
export function runConformance(run, spawn = spawnChild) {
  return new Promise((resolve) => {
    const child = spawn(run.command, run.args, { cwd: root, env: run.env, stdio: 'inherit', shell: false });
    child.on('error', (error) => {
      console.error(`Vitest couldn’t start: ${error.message}`);
      resolve(1);
    });
    child.on('close', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const run = conformanceRun(process.argv.slice(2), process.env);
  if ('message' in run) {
    console.error(run.message);
    process.exitCode = run.exitCode;
  } else {
    const code = await runConformance(run);
    const summary = readSummary(run);
    if (summary) {
      console.log(`\nConformance summary\n${JSON.stringify(summary, null, 2)}`);
      if (run.summary) writeFileSync(run.summary, `${JSON.stringify(summary, null, 2)}\n`);
    }
    process.exitCode = code !== 0 ? code : summary?.passed ? 0 : 1;
  }
}
