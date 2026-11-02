#!/usr/bin/env node
// `pnpm driver:conformance <path> [--engine <id>] [--host H] [--port P] [--user U] [--summary <file>]` (WP 5.1 PR 7,
// plan §3.8): runs the driver conformance suite against an external driver's folder through the real host. The
// arguments are checked here; Vitest then runs test/external-drivers/conformance.test.ts with them in SUITE_DRIVER_*
// variables, without a shell. The password comes only from SUITE_DRIVER_PASSWORD, so it never shows in a process
// list or shell history. At the end it prints the conformance summary (each group passed, failed or skipped with its
// reason); `--summary` writes the record WP 5.2's registry carries for the version (plan §3.7), failures included.
import { spawn as spawnChild } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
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

/** Group names, test names and reasons in the registry's record are at most this long (plan §3.7). */
const TEXT_MAX = 200;
/** At most this many groups per list, and four times as many failed tests (the contract's caps). */
const GROUPS_MAX = 64;
const cut = (/** @type {string} */ text) => text.slice(0, TEXT_MAX);

/** The contract version this checkout's runner is, the record's `suite`. */
export function contractVersion() {
  const source = readFileSync(path.join(root, 'packages/contracts/src/version.ts'), 'utf8');
  const version = /export const CONTRACT_VERSION = '(\d+\.\d+\.\d+)'/.exec(source)?.[1];
  if (!version) throw new Error('CONTRACT_VERSION not found in packages/contracts/src/version.ts');
  return version;
}

/**
 * The record WP 5.2's registry carries for a driver version (plan §3.7), failures included: per engine, the groups
 * that ran without a failure (the runner's own checks as `runner`), each group skipped whole with its reason, and each
 * failed test with its group.
 * @param {{ testResults: { assertionResults: TestResult[] }[] }} report
 * @param {{ suite: string, ranAt: string, platform: string, engine: string,
 *   driver: { id: string, version: string, manifestSha256: string } }} meta
 */
export function registrySummary(report, meta) {
  /** @type {Map<string, { ran: boolean, failed: string[], reason: string | null }>} */
  const groups = new Map();
  for (const file of report.testResults)
    for (const result of file.assertionResults) {
      const [top = '', title = ''] = result.ancestorTitles;
      let name;
      let reason = null;
      if (RUNNER_TITLE.test(top)) name = 'runner';
      else if (SUITE_TITLE.test(top)) {
        const skipped = SKIPPED_GROUP.exec(title);
        name = skipped?.[1] ?? title;
        reason = skipped?.[2] ?? null;
      } else continue;
      const group = groups.get(name) ?? { ran: false, failed: [], reason };
      if (result.status === 'passed' || result.status === 'failed') group.ran = true;
      if (result.status === 'failed') group.failed.push(result.title);
      groups.set(name, group);
    }
  const entries = [...groups];
  return {
    format: 1,
    suite: meta.suite,
    ranAt: meta.ranAt,
    platform: meta.platform,
    driver: meta.driver,
    engines: {
      [meta.engine]: {
        passed: entries
          .filter(([, group]) => group.ran && group.failed.length === 0)
          .map(([name]) => cut(name))
          .slice(0, GROUPS_MAX),
        skipped: entries
          .filter(([, group]) => !group.ran)
          .map(([name, group]) => ({ group: cut(name), reason: cut(group.reason ?? 'skipped') }))
          .slice(0, GROUPS_MAX),
        failed: entries
          .flatMap(([name, group]) => group.failed.map((test) => ({ group: cut(name), test: cut(test) })))
          .slice(0, GROUPS_MAX * 4),
      },
    },
  };
}

/**
 * A finished run's overview and its registry record, from its report and the folder's manifest; null when the run
 * left no report.
 * @param {ConformanceRun} run
 */
export function readRun(run) {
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
  let manifestSha256 = '';
  try {
    const bytes = readFileSync(path.join(run.folder, 'suite-driver.json'));
    manifestSha256 = createHash('sha256').update(bytes).digest('hex');
    manifest = JSON.parse(bytes.toString('utf8'));
  } catch {
    // The run itself said what is wrong with the folder.
  }
  const titles = report.testResults.flatMap((/** @type {{ assertionResults: TestResult[] }} */ file) =>
    file.assertionResults.map((result) => result.ancestorTitles[0] ?? ''),
  );
  const engine = titles.map((title) => SUITE_TITLE.exec(title)?.[1]).find(Boolean) ?? run.engine ?? '';
  const driverId = String(manifest.id ?? '');
  const version = String(manifest.version ?? '');
  return {
    overview: conformanceSummary(report, { driverId, version, engine }),
    record: registrySummary(report, {
      suite: contractVersion(),
      ranAt: new Date().toISOString(),
      platform: `${process.platform}-${process.arch}`,
      engine,
      driver: { id: driverId, version, manifestSha256 },
    }),
  };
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
    const result = readRun(run);
    if (result) {
      console.log(`\nConformance summary\n${JSON.stringify(result.overview, null, 2)}`);
      // The registry's record, failures included (WP 5.2 plan §3.7).
      if (run.summary) {
        writeFileSync(run.summary, `${JSON.stringify(result.record, null, 2)}\n`);
        console.log(`The registry's record is in ${run.summary}.`);
      }
    }
    process.exitCode = code !== 0 ? code : result?.overview.passed ? 0 : 1;
  }
}
