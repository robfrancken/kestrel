import {
  DEPLOY_FINAL_STATES,
  SMOKE_RUNS_KEPT,
  suiteError,
  type DeploySmokeCheck,
  type SmokeCheckReason,
  type SmokeCheckResult,
  type SmokeRun,
  type SmokeRunSummary,
  type SmokeTimelineData,
  type SmokeTrigger,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { closeConnection, openConnection } from '#mock-core/runtime/connections';
import { omit } from '#mock-core/runtime/omit';
import { effective } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { appendTimeline } from '#mock-core/runtime/timeline';
import { runRecord } from './queries';
import { refusal } from './refusals';
import { currentRelease, deployFolder, deployStore, type RunRecord } from './store';
import { usableTarget } from './target';

// Smoke checks in the mock (deploy Phase 4 plan §3.1): the recipe's checks against canned answers, for the deploy whose
// release is live, refused `notCurrent` as the core refuses it: by this machine's records, while a deploy to the
// environment is in progress, for a deploy to another Server or path, and, before code checks, when the Server's
// `current` isn't the deploy's release. A SQL check reads through the environment's linked connection (none:
// `notLinked`), opening it from the window that asked when it is closed (no window: `connectionFailed`); an after-deploy
// run closes the connection it opened. Anything but a read is `refusedWrite`; it counts one row, whose first cell is 1,
// or 0 for a statement about `orders`. Its result keeps that number, never text. A code check returns `"redis"`, kept
// as its type only, one that throws fails with its exception's class, never the message, and none runs where the
// environment's execute rung is block (`refusedWrite`).
// A failed check offers a rollback; nothing rolls back here.

const READ = /^\s*(?:select|with|show|explain)\b/i;

const summaryOf = (run: SmokeRun): SmokeRunSummary => omit(run, 'checks');

/** Where a run's checks run: its linked connection, the window asking, and whether code may run there. */
interface Where {
  connectionId: string | null;
  origin: OriginPort | null;
  codeBlocked: boolean;
}

function linkedConnection(mock: MockState, projectId: string, environmentKey: string): string | null {
  return (
    mock.projectLinks.find(
      (link) =>
        link.projectId === projectId &&
        link.environmentKey === environmentKey &&
        link.applet === 'database' &&
        link.kind === 'connection' &&
        mock.connections.has(link.targetId),
    )?.targetId ?? null
  );
}

/** A check that didn't run, or stopped before it read anything, as the core's blankResult. */
function blank(
  check: DeploySmokeCheck,
  status: 'error' | 'skipped',
  reason: SmokeCheckReason,
  ms: number | null,
): SmokeCheckResult {
  const base = { id: check.id, name: check.name, status, ms, reason };
  return check.kind === 'sql'
    ? { ...base, kind: 'sql', rows: null, value: null, matched: null, errorCode: null }
    : { ...base, kind: 'code', valueType: null, value: null, exception: null };
}

async function sqlResult(
  mock: MockState,
  check: DeploySmokeCheck & { kind: 'sql' },
  where: Where,
  opened: () => void,
): Promise<SmokeCheckResult> {
  const { connectionId, origin } = where;
  if (connectionId === null) return blank(check, 'error', 'notLinked', 0);
  if (!READ.test(check.sql)) return blank(check, 'error', 'refusedWrite', 0);
  if (mock.open.get(connectionId)?.state !== 'ready') {
    if (origin === null) return blank(check, 'error', 'connectionFailed', 0);
    try {
      await openConnection(mock, connectionId, origin, new AbortController().signal);
      opened();
    } catch {
      return blank(check, 'error', 'connectionFailed', 0);
    }
  }
  const base = { id: check.id, name: check.name, kind: 'sql' as const, errorCode: null };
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

function codeResult(check: DeploySmokeCheck & { kind: 'code' }, where: Where): SmokeCheckResult {
  if (where.codeBlocked) return blank(check, 'error', 'refusedWrite', 0);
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
    failedIds: run.checks.filter((c) => c.status === 'failed' || c.status === 'error').map((c) => c.id),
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

/**
 * As the core: why the record's run isn't the environment's current release by this machine's records, or null. The
 * newest run that left a release live must be it, it must have succeeded, and no deploy to the environment may be in
 * progress.
 */
function notCurrent(mock: MockState, { run }: RunRecord): string | null {
  const runs = [...deployStore(mock).runs.values()]
    .filter((r) => r.run.projectId === run.projectId && r.run.environmentKey === run.environmentKey)
    .sort((a, b) => b.seq - a.seq);
  if (runs.some((r) => !DEPLOY_FINAL_STATES.includes(r.run.state)))
    return 'A deploy to this environment is in progress';
  const live = runs.find((r) => r.run.live);
  return live?.run.deployId === run.deployId && run.state === 'succeeded'
    ? null
    : 'Smoke checks run only against the release that is live now';
}

/** deploy.smoke.run, and a successful deploy's own run when its environment says `smokeAfterDeploy`. */
export async function runSmoke(
  mock: MockState,
  deployId: string,
  origin: OriginPort | null,
  trigger: SmokeTrigger = 'user',
): Promise<{ smokeRunId: string }> {
  const record = runRecord(mock, deployId);
  const { run } = record;
  const { smokeRuns } = deployStore(mock);
  // One deploy has one run at a time.
  const running = [...smokeRuns.values()].find((r) => r.deployId === deployId && r.state === 'running');
  if (running) return { smokeRunId: running.smokeRunId };
  const why = notCurrent(mock, record);
  if (why !== null) throw refusal('INVALID_INPUT', 'notCurrent', why);
  const target = usableTarget(mock, run.projectId, run.environmentKey, 'approved');
  if (!target.servers.some((server) => server.id === record.serverId) || run.path !== target.settings.path)
    throw refusal(
      'INVALID_INPUT',
      'notCurrent',
      'That deploy went to another Server or path than the environment deploys to now',
    );
  if (target.recipe.smoke.length === 0)
    throw refusal('INVALID_INPUT', 'noSmokeChecks', 'The recipe has no smoke checks');
  // Code runs in the Server's live release: another machine may have deployed since this one's records.
  const live = currentRelease(deployFolder(mock, record.serverId, run.path))?.releaseId ?? null;
  if (target.recipe.smoke.some((check) => check.kind === 'code') && origin !== null && live !== run.releaseId)
    throw refusal(
      'INVALID_INPUT',
      'notCurrent',
      'The release live on the Server isn’t this deploy’s: another deploy replaced it',
    );
  const where: Where = {
    connectionId: linkedConnection(mock, run.projectId, run.environmentKey),
    origin,
    codeBlocked:
      effective(mock, { projectId: run.projectId, environmentKey: run.environmentKey }).policy.rungs
        .execute === 'block',
  };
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
  smokeRuns.set(smoke.smokeRunId, smoke);
  mock.events.broadcast('deploy.smoke.changed', { run: summaryOf(smoke) });
  let opened = false;
  const checks: SmokeCheckResult[] = [];
  for (const check of target.recipe.smoke)
    checks.push(
      check.kind === 'sql'
        ? await sqlResult(mock, check, where, () => (opened = true))
        : codeResult(check, where),
    );
  // A run after a deploy lets go of the connection it opened; a window that had it open keeps it.
  if (opened && trigger === 'afterDeploy' && where.connectionId !== null && origin !== null)
    closeConnection(mock, where.connectionId, origin);
  smoke.checks = checks;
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
export async function smokeAfterDeploy(mock: MockState, deployId: string): Promise<void> {
  const { run, origin } = runRecord(mock, deployId);
  try {
    if (usableTarget(mock, run.projectId, run.environmentKey).settings.smokeAfterDeploy === true)
      await runSmoke(mock, deployId, origin, 'afterDeploy');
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
