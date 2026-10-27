import {
  SMOKE_RUNS_KEPT,
  suiteError,
  type DeploySmokeCheck,
  type SmokeCheckResult,
  type SmokeRun,
  type SmokeRunSummary,
  type SmokeTimelineData,
  type SmokeTrigger,
} from '@suite/contracts';

import { omit } from '#mock-core/runtime/omit';
import type { MockState } from '#mock-core/runtime/state';
import { appendTimeline } from '#mock-core/runtime/timeline';
import { runRecord } from './queries';
import { refusal } from './refusals';
import { currentRelease, deployFolder, deployStore } from './store';
import { usableTarget } from './target';

// Smoke checks in the mock (deploy Phase 4 plan §3.1): the recipe's checks against canned answers, for the deploy whose
// release is live. A SQL check reads through the environment's linked connection (none: `notLinked`), and anything
// but a read is `refusedWrite`; it counts one row, whose first cell is 1, or 0 for a statement about `orders`. Its
// result keeps that number, never text. A code check returns `"redis"`, kept as its type only, and one that throws
// fails with its exception's class, never the message.
// A failed check offers a rollback; nothing rolls back here.

const READ = /^\s*(?:select|with|show|explain)\b/i;

const summaryOf = (run: SmokeRun): SmokeRunSummary => omit(run, 'checks');

function linkedConnection(mock: MockState, projectId: string, environmentKey: string): boolean {
  return mock.projectLinks.some(
    (link) =>
      link.projectId === projectId &&
      link.environmentKey === environmentKey &&
      link.applet === 'database' &&
      link.kind === 'connection' &&
      mock.connections.has(link.targetId),
  );
}

function sqlResult(check: DeploySmokeCheck & { kind: 'sql' }, linked: boolean): SmokeCheckResult {
  const base = { id: check.id, name: check.name, kind: 'sql' as const, errorCode: null };
  if (!linked)
    return {
      ...base,
      status: 'error',
      ms: null,
      reason: 'notLinked',
      rows: null,
      value: null,
      matched: null,
    };
  if (!READ.test(check.sql))
    return {
      ...base,
      status: 'error',
      ms: 3,
      reason: 'refusedWrite',
      rows: null,
      value: null,
      matched: null,
    };
  const value = /\borders\b/i.test(check.sql) ? 0 : 1;
  const rows: number = 1;
  const { expect } = check;
  const matched =
    expect === 'rows'
      ? rows > 0
      : expect === 'noRows'
        ? rows === 0
        : expect.op === 'eq'
          ? String(value) === String(expect.value)
          : expect.op === 'ne'
            ? String(value) !== String(expect.value)
            : expect.op === 'gt'
              ? value > Number(expect.value)
              : value < Number(expect.value);
  return { ...base, status: matched ? 'passed' : 'failed', ms: 12, reason: null, rows, value, matched };
}

function codeResult(check: DeploySmokeCheck & { kind: 'code' }): SmokeCheckResult {
  const base = { id: check.id, name: check.name, kind: 'code' as const };
  if (/\bthrow\b/.test(check.code))
    return {
      ...base,
      status: 'failed',
      ms: 40,
      reason: null,
      valueType: null,
      value: null,
      exception: 'RuntimeException',
    };
  return {
    ...base,
    status: 'passed',
    ms: 85,
    reason: null,
    valueType: 'string',
    value: null,
    exception: null,
  };
}

function finish(mock: MockState, run: SmokeRun): void {
  const count = (status: SmokeCheckResult['status']) => run.checks.filter((c) => c.status === status).length;
  Object.assign(run, {
    passed: count('passed'),
    failed: count('failed'),
    errors: count('error'),
    skipped: count('skipped'),
    finishedAt: mock.iso(),
  });
  run.state = run.failed > 0 ? 'failed' : run.errors > 0 ? 'error' : 'passed';
  const data: SmokeTimelineData = {
    smokeRunId: run.smokeRunId,
    deployId: run.deployId,
    trigger: run.trigger,
    outcome: run.state,
    passed: run.passed,
    failed: run.failed,
    errors: run.errors,
    skipped: run.skipped,
    failedIds: run.checks.filter((c) => c.status === 'failed').map((c) => c.id),
  };
  try {
    appendTimeline(mock, {
      projectId: run.projectId,
      environmentKey: run.environmentKey,
      applet: 'deploy',
      kind: 'smoke',
      outcome: run.state === 'passed' ? 'ok' : 'failed',
      summary: `smoke checks · ${run.passed} passed, ${run.failed} failed, ${run.errors} errors`,
      targetRef: run.smokeRunId,
      rung: null,
      rungSource: null,
      link: null,
      data: { ...data },
    });
  } catch {
    // Recording never fails a run (the Project may have gone meanwhile).
  }
}

/** deploy.smoke.run, and a successful deploy's own run when its environment says `smokeAfterDeploy`. */
export function runSmoke(
  mock: MockState,
  deployId: string,
  trigger: SmokeTrigger = 'user',
): { smokeRunId: string } {
  const record = runRecord(mock, deployId);
  const { run } = record;
  const live = currentRelease(deployFolder(mock, record.serverId, run.path))?.releaseId ?? null;
  if (run.state !== 'succeeded' || run.releaseId === null || run.releaseId !== live)
    throw refusal('INVALID_INPUT', 'notCurrent', 'Smoke checks run against the live release only');
  const target = usableTarget(mock, run.projectId, run.environmentKey, 'approved');
  if (target.recipe.smoke.length === 0)
    throw refusal('INVALID_INPUT', 'noSmokeChecks', 'The recipe has no smoke checks');
  const linked = linkedConnection(mock, run.projectId, run.environmentKey);
  const smoke: SmokeRun = {
    smokeRunId: mock.runtimeId('smoke'),
    deployId,
    projectId: run.projectId,
    environmentKey: run.environmentKey,
    trigger,
    state: 'running',
    startedAt: mock.iso(),
    finishedAt: null,
    passed: 0,
    failed: 0,
    errors: 0,
    skipped: 0,
    checks: [],
  };
  const { smokeRuns } = deployStore(mock);
  smokeRuns.set(smoke.smokeRunId, smoke);
  mock.events.broadcast('deploy.smoke.changed', { run: summaryOf(smoke) });
  smoke.checks = target.recipe.smoke.map((check) =>
    check.kind === 'sql' ? sqlResult(check, linked) : codeResult(check),
  );
  finish(mock, smoke);
  // Keep the environment's newest SMOKE_RUNS_KEPT.
  const mine = [...smokeRuns.values()].filter(
    (r) => r.projectId === smoke.projectId && r.environmentKey === smoke.environmentKey,
  );
  for (const old of mine.slice(0, Math.max(0, mine.length - SMOKE_RUNS_KEPT)))
    smokeRuns.delete(old.smokeRunId);
  mock.events.broadcast('deploy.smoke.changed', { run: summaryOf(smoke) });
  return { smokeRunId: smoke.smokeRunId };
}

/**
 * Deploy Phase 4 plan §3.1.2 (Q1): an environment with `smokeAfterDeploy` runs its checks once a deploy is live, under
 * the same approval. The deploy's outcome stays its own: a refusal here (no checks, an unapproved recipe) is no error.
 */
export function smokeAfterDeploy(mock: MockState, deployId: string): void {
  const { run } = runRecord(mock, deployId);
  try {
    if (usableTarget(mock, run.projectId, run.environmentKey).settings.smokeAfterDeploy === true)
      runSmoke(mock, deployId, 'afterDeploy');
  } catch {
    // Nothing to run, or nothing allowed to: the deploy succeeded all the same.
  }
}

export function getSmoke(mock: MockState, smokeRunId: string): SmokeRun {
  const run = deployStore(mock).smokeRuns.get(smokeRunId);
  if (!run) throw suiteError('NOT_FOUND', `Smoke run ${smokeRunId} not found`);
  return structuredClone(run);
}

export function listSmoke(
  mock: MockState,
  projectId: string,
  environmentKey: string,
): { runs: SmokeRunSummary[] } {
  const runs = [...deployStore(mock).smokeRuns.values()]
    .filter((r) => r.projectId === projectId && r.environmentKey === environmentKey)
    .reverse();
  return { runs: runs.map(summaryOf) };
}
