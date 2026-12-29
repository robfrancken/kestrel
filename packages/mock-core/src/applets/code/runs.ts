import {
  CODE_FAILURE_STATUSES,
  runLevel,
  suiteError,
  type CodeRecordedLevel,
  type CodeRunEvent,
  type CodeRunOutcome,
  type CodeScratchpadRef,
  type EnvironmentTag,
  toolData,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { sha256Hex } from '#mock-core/runtime/hash';
import { projectRecord } from '#mock-core/runtime/projects';
import { effective, registerPreview, requireApproval } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { appliableRun, rememberRun, type CodeRunParams, type RunRecord } from './apply';
import { cannedRun, PHP_VERSION, type CannedContext, type CannedStep, type QueryFacts } from './canned';
import { environmentTarget } from './environments';
import {
  FAKE_CODE_FOLDERS,
  FAKE_HOME,
  FAKE_LERD_PHP,
  FAKE_PHP,
  type FakeCodeFolder,
  type FakePhp,
} from './fixtures';
import { recordHistory } from './history';
import { approvalSummary, previewHash, riskClassFor } from './levels';
import { lint } from './lint';
import { scratchpad } from './scratchpads';
import { recordTimeline } from './timeline';

// code.run, code.apply and code.cancel in the mock (run-code design §3.1, §3.3; query-lens design §5): the same
// target resolution, approvals and event routing as the core, playing a canned script instead of PHP.

export type { CodeRunParams } from './apply';

interface CodeRun {
  origin: OriginPort;
  timers: Set<ReturnType<typeof setTimeout>>;
  outcome: CodeRunOutcome;
  /** Whether a Dry run without the app's database layer goes ahead (CannedContext.rollbackOptional). */
  rollbackOptional: boolean;
  record: RunRecord;
}

const NO_FOLDER: FakeCodeFolder = { laravel: false, dockerServices: [], classNames: [], shared: [] };

/** What the fake folder holds for the code applet; an unknown or temp folder holds nothing. */
export function codeFolder(path: string): FakeCodeFolder {
  return FAKE_CODE_FOLDERS[path.replace(/[\\/]+$/, '')] ?? NO_FOLDER;
}

/** The PHP code.phpBinary names (TOOL_NOT_FOUND when it isn't there), else the one detection finds, or null. */
export function configuredPhp(mock: MockState): FakePhp | null {
  const binary = mock.settings['code.phpBinary'];
  if (binary !== '') {
    const found = FAKE_PHP.find((php) => php.binary === binary);
    if (!found)
      throw suiteError('TOOL_NOT_FOUND', `No PHP at ${binary}`, {
        hint: 'Check the PHP binary in Settings.',
        data: { ...toolData('php') },
      });
    return found;
  }
  return mock.scenario.name === 'errors' ? null : (FAKE_PHP[0] ?? null);
}

const runStores = new WeakMap<MockState, Map<string, CodeRun>>();

function stop(runs: Map<string, CodeRun>, run: CodeRun): void {
  for (const timer of run.timers) clearTimeout(timer);
  run.timers.clear();
  runs.delete(run.record.runId);
}

/** The mock's live runs; the first use registers their clean-up with the mock's lifecycle. */
function runsOf(mock: MockState): Map<string, CodeRun> {
  let runs = runStores.get(mock);
  if (!runs) {
    const store = new Map<string, CodeRun>();
    runs = store;
    runStores.set(mock, store);
    mock.lifecycle.released.push((origin) => {
      for (const run of [...store.values()]) if (run.origin.id === origin.id) stop(store, run);
    });
    mock.lifecycle.closed.push(() => {
      for (const run of [...store.values()]) stop(store, run);
    });
  }
  return runs;
}

interface Plan extends Pick<CannedContext, 'laravel' | 'failure' | 'facts'> {
  /** The target as the approval shows it: the core's plan label. */
  label: string;
  /** Equal for equal targets (the core's targetIdentity); null for a failed plan. */
  identity: string | null;
  /** The Project environment whose rungs apply; null for local and global runs and for a failed plan. */
  context: { projectId: string; environmentKey: string } | null;
  environment: { key: string; name: string; tag: EnvironmentTag } | null;
}

const DRIVERS: Readonly<Record<string, string>> = {
  postgres: 'pgsql',
  mysql: 'mysql',
  mariadb: 'mariadb',
  sqlite: 'sqlite',
};

const NO_CONNECTION: QueryFacts = { connection: 'sqlite', driver: 'sqlite', database: null };

/** The facts of the environment's linked database connection: Laravel names its default connection after the driver. */
function queryFacts(mock: MockState, projectId: string, environmentKey: string): QueryFacts {
  const link = mock.projectLinks.find(
    (l) =>
      l.projectId === projectId &&
      l.environmentKey === environmentKey &&
      l.applet === 'database' &&
      l.kind === 'connection',
  );
  const connection = link && mock.connections.get(link.targetId);
  const driver = connection && DRIVERS[connection.engine];
  if (!connection || driver === undefined) return NO_CONNECTION;
  return { connection: driver, driver, database: connection.database ?? connection.file ?? null };
}

/** Resolves where a run happens and what would make it fail before it starts (the core's planRun). */
function planRun(mock: MockState, params: CodeRunParams): Plan {
  const errors = mock.scenario.name === 'errors';
  // 2.77.0: Lerd's container reaches only folders under the home folder; `folder` null is the global scratchpad's,
  // the app's temp folder, which it reaches too.
  const local = (folder: string | null = null): Plan['failure'] => {
    const php = errors ? null : configuredPhpOrNull(mock);
    if (php === null) return { code: 'phpNotFound' };
    const outsideHome = folder !== null && folder !== FAKE_HOME && !folder.startsWith(`${FAKE_HOME}/`);
    return php.binary === FAKE_LERD_PHP && outsideHome ? { code: 'folderUnreachable', detail: folder } : null;
  };
  const outside = { context: null, environment: null, facts: NO_CONNECTION };
  if (params.projectId !== undefined) projectRecord(mock, params.projectId);
  // "Local folder…" never runs in place of an environment's protection.
  if (params.target !== undefined && params.environmentKey !== undefined)
    throw suiteError('INVALID_INPUT', 'A code run names an environment or a local folder, not both');
  // Local sites design §6.3: a site target, as the core answers it until WP 13.13: no site runs it yet.
  if (params.target?.kind === 'site') {
    const label = `site ${params.target.siteId}`;
    return {
      ...outside,
      laravel: false,
      failure: { code: 'targetInvalid', detail: 'noSite' },
      label,
      identity: label,
    };
  }
  if (params.target) {
    const { path } = params.target;
    const label = `local ${path}`;
    return { ...outside, laravel: codeFolder(path).laravel, failure: local(path), label, identity: label };
  }
  if (params.projectId === undefined || params.environmentKey === undefined)
    return { ...outside, laravel: false, failure: local(), label: 'local', identity: 'local' };

  const { project, environment, info } = environmentTarget(mock, params.projectId, params.environmentKey);
  const { settings } = info;
  const laravel = codeFolder(project.rootPath).laravel;
  const where =
    settings.target === 'server'
      ? `server ${info.serverName ?? '?'}:${settings.path}`
      : settings.target === 'docker'
        ? `docker ${settings.service}:${settings.path}`
        : settings.target === 'local'
          ? `local ${project.rootPath}`
          : settings.target;
  const base = {
    laravel,
    label: `${project.name} · ${environment.name} (${where})`,
    environment: { key: environment.key, name: environment.name, tag: environment.tag },
    facts: queryFacts(mock, params.projectId, params.environmentKey),
  };
  if (info.problem !== null)
    return {
      ...base,
      failure: { code: 'targetInvalid', detail: info.problem },
      identity: null,
      context: null,
    };
  let failure: Plan['failure'] = null;
  if (errors && settings.target === 'server') failure = { code: 'sshFailed', detail: 'SSH_AUTH_FAILED' };
  else if (errors && settings.target === 'docker')
    failure = { code: 'serviceNotRunning', detail: settings.service };
  else if (settings.target === 'local') failure = local(project.rootPath);
  return {
    ...base,
    failure,
    identity: JSON.stringify([project.rootPath, settings, info.serverName]),
    context: { projectId: params.projectId, environmentKey: params.environmentKey },
  };
}

function configuredPhpOrNull(mock: MockState): FakePhp | null {
  try {
    return configuredPhp(mock);
  } catch {
    return null;
  }
}

/** The scratchpad a run's history belongs to, and the name its traces use. */
function scratchpadOf(
  mock: MockState,
  params: CodeRunParams,
): { ref: CodeScratchpadRef | null; name: string } {
  if (params.scratchpadId !== undefined)
    return {
      ref: { source: 'personal', scratchpadId: params.scratchpadId },
      name: scratchpad(mock, params.scratchpadId).name,
    };
  if (params.sharedFileName !== undefined && params.projectId !== undefined)
    return {
      ref: { source: 'shared', projectId: params.projectId, fileName: params.sharedFileName },
      name: params.sharedFileName.replace(/\.php$/, ''),
    };
  return { ref: null, name: 'scratchpad' };
}

/** `exit(3);` or `die(3);` in the code: the status the canned process ends with. */
const EXIT_STATUS = /\b(?:exit|die)\s*\(\s*(\d{1,3})\s*\)/;

/**
 * The process's exit status (2.83.0): the code's own `exit(n)`, else 0, for a run that ended on its own; null for one
 * that was stopped or never started.
 */
const exitCodeOf = (code: string, outcome: CodeRunOutcome): number | null =>
  outcome === 'ok' || outcome === 'exception' ? Number(EXIT_STATUS.exec(code)?.[1] ?? 0) : null;

/** Sends code.run.finished, then keeps the run for Apply, its preview, its history and its timeline entry. */
function finish(mock: MockState, runs: Map<string, CodeRun>, run: CodeRun, outcome: CodeRunOutcome): void {
  stop(runs, run);
  const { record } = run;
  record.finishedAt = mock.now().getTime();
  record.durationMs = Math.max(0, record.finishedAt - record.startedAt);
  record.outcome = outcome;
  record.exitCode = exitCodeOf(record.params.code, outcome);
  mock.events.toOrigin(run.origin, 'code.run.finished', {
    runId: record.runId,
    durationMs: record.durationMs,
    php: record.php === null ? null : { version: record.php },
    outcome,
    exitCode: record.exitCode,
  });
  rememberRun(mock, record);
  if (
    record.level === 'dryRun' &&
    record.context &&
    record.previewHash !== null &&
    outcome === 'ok' &&
    record.writes?.length
  )
    registerPreview(mock, {
      applet: 'code',
      riskClass: record.applyRiskClass,
      target: record.target.label,
      payloadHash: record.previewHash,
      summary: approvalSummary({
        level: 'apply',
        code: record.params.code,
        findings: lint(record.params.code),
        writes: record.writes,
      }),
    });
  recordHistory(mock, record);
  recordTimeline(mock, record);
}

function emit(mock: MockState, run: CodeRun, event: CodeRunEvent): void {
  if (event.type === 'status' && event.code === 'started') run.record.php = PHP_VERSION;
  if (event.type === 'status' && CODE_FAILURE_STATUSES.has(event.code)) run.outcome = 'failed';
  // A Dry run that couldn't roll back stopped before the code ran (the core's runs.ts).
  if (event.type === 'status' && event.code === 'rollbackUnavailable' && !run.rollbackOptional)
    run.outcome = 'failed';
  if (event.type === 'exception') run.outcome = 'exception';
  if (event.type === 'writes') run.record.writes = event.items;
  run.record.events.push(event);
  mock.events.toOrigin(run.origin, 'code.run.event', { runId: run.record.runId, event });
}

/** Plays the steps one after another; the last one finishes the run unless it waits forever. */
function play(
  mock: MockState,
  runs: Map<string, CodeRun>,
  run: CodeRun,
  steps: CannedStep[],
  index = 0,
): void {
  const step = steps[index];
  if (!step) return finish(mock, runs, run, run.outcome);
  if ('wait' in step) return;
  const timer = setTimeout(() => {
    run.timers.delete(timer);
    emit(mock, run, step.event);
    play(mock, runs, run, steps, index + 1);
  }, step.delayMs);
  run.timers.add(timer);
}

/**
 * Plans the run, lints it in a Project environment and asks the ladder with the level's risk class (an Apply passes
 * its dry run's preview hash), then starts it on the next tick so `{ runId }` arrives first. A refusal starts nothing.
 */
async function launch(
  mock: MockState,
  input: { params: CodeRunParams; level: CodeRecordedLevel; of: RunRecord | null },
  origin: OriginPort,
  signal: AbortSignal,
): Promise<{ runId: string }> {
  const { params, level, of } = input;
  const { ref, name } = scratchpadOf(mock, params);
  const plan = planRun(mock, params);
  if (of && plan.identity !== of.target.identity)
    throw suiteError('INVALID_INPUT', "The environment's target changed since the dry run", {
      hint: 'Dry-run again.',
    });
  const findings = plan.context ? lint(params.code) : [];
  const protectedEnvironment = plan.context ? effective(mock, plan.context).policy.protected : false;
  const approval = plan.context
    ? await requireApproval(
        mock,
        {
          applet: 'code',
          riskClass: riskClassFor(level, protectedEnvironment, findings),
          target: plan.label,
          context: plan.context,
          summary: approvalSummary({ level, code: params.code, findings, writes: of?.writes ?? [] }),
          ...(of?.previewHash ? { previewHash: of.previewHash } : {}),
        },
        origin,
        signal,
      )
    : null;
  // §5.1's one exception to a Dry run failing closed on plain PHP: the old rollback flag outside a Project, where no
  // level asks for approval. Never in a Project environment, so a Dry run there can't commit under a weaker approval.
  const rollbackOptional = level === 'dryRun' && params.level === undefined && plan.environment === null;
  const steps = cannedRun(params.code, {
    laravel: plan.laravel,
    level,
    rollbackOptional,
    failure: plan.failure,
    name,
    facts: plan.facts,
    delay: () => 15 + Math.floor(mock.rng() * 26) + mock.scenario.latency(mock.rng),
  });
  const writes = steps.flatMap((s) => ('event' in s && s.event.type === 'writes' ? s.event.items : []));
  const hash =
    level === 'dryRun' && plan.context && plan.identity !== null && writes.length > 0
      ? await previewHash({ code: params.code, targetIdentity: plan.identity, writes })
      : (of?.previewHash ?? null);
  const record: RunRecord = {
    runId: mock.runtimeId('code-run'),
    params,
    level,
    applyOf: of?.runId ?? null,
    scratchpad: ref,
    scratchpadName: name,
    context: plan.context,
    environment: plan.environment,
    protectedEnvironment,
    target: { label: plan.label, identity: plan.identity },
    approvalId: approval?.approvalId ?? null,
    lintRules: [...new Set(findings.map((f) => f.rule))],
    applyRiskClass: riskClassFor('apply', protectedEnvironment, findings),
    codeSha256: await sha256Hex(params.code),
    previewHash: hash,
    startedAt: mock.now().getTime(),
    finishedAt: null,
    durationMs: null,
    outcome: null,
    php: null,
    writes: null,
    events: [],
  };
  const runs = runsOf(mock);
  const run: CodeRun = { origin, timers: new Set(), outcome: 'ok', rollbackOptional, record };
  runs.set(record.runId, run);
  recordTimeline(mock, record);
  const start = setTimeout(() => {
    run.timers.delete(start);
    const timeout = setTimeout(
      () => finish(mock, runs, run, 'timeout'),
      mock.settings['code.timeoutSeconds'] * 1000,
    );
    run.timers.add(timeout);
    play(mock, runs, run, steps);
  }, 0);
  run.timers.add(start);
  return { runId: record.runId };
}

export function startRun(
  mock: MockState,
  params: CodeRunParams,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<{ runId: string }> {
  return launch(mock, { params, level: runLevel(params), of: null }, origin, signal);
}

/** code.apply: reruns a reviewed dry run from its record, as an Apply in the window that asked. */
export function applyRun(
  mock: MockState,
  runId: string,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<{ runId: string }> {
  const of = appliableRun(mock, runId);
  return launch(mock, { params: of.params, level: 'apply', of }, origin, signal);
}

/** Cancels a run of this window's; NOT_FOUND for an unknown, finished or another window's run. */
export function cancelRun(mock: MockState, runId: string, origin: OriginPort): void {
  const runs = runsOf(mock);
  const run = runs.get(runId);
  if (!run || run.origin.id !== origin.id) throw suiteError('NOT_FOUND', `Run ${runId} not found`);
  finish(mock, runs, run, 'cancelled');
}
