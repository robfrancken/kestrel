import {
  suiteError,
  type DeployPlan,
  type DeployPlanStep,
  type DeployRelease,
  type DeployRun,
  type DeployRunKind,
  type PreviewRequiredData,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { requireApproval } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { branchCommits, commitOn, DEPLOY_USER, isSha } from './canned';
import {
  activateSteps,
  approvalSummary,
  pendingStep,
  prepareSteps,
  rollbackSteps,
  scriptSteps,
} from './plan';
import { addRun, runRecord } from './queries';
import { deployLink, notify, recordTimeline } from './records';
import { refusal } from './refusals';
import { buildPlan, registerPlan } from './run-plan';
import {
  changed,
  finish,
  isFinal,
  labelOf,
  legFolders,
  play,
  print,
  refuseLocked,
  setLegs,
  stepTicks,
} from './stage';
import { currentRelease, deployFolder, deployStore, type RunLeg, type RunRecord } from './store';
import { usableTarget, type UsableTarget } from './target';

// Deploys and rollbacks in the mock (deploy applet design §3.4–§3.8): the same states, lock, approvals, plans and
// refusals as the core; stage.ts plays each stage on timers. Deploy Phase 2 plan §3.7: an environment with several
// Servers runs one leg per Server, prepared together, planned and approved once, and switched together.

// ── Plans and approval ──────────────────────────────────────────────────────────────────────────────────────────

/** Runs the stage that needed the approval: activate, rollback or script. */
function activate(mock: MockState, record: RunRecord, approvalId: string): void {
  const { run } = record;
  run.approvalId = approvalId;
  run.state = 'running';
  for (const [, folder] of legFolders(mock, record))
    if (folder.lock?.deployId === run.deployId) folder.lock.state = 'activating';
  setLegs(record, 'preswitch');
  recordTimeline(mock, record);
  changed(mock, record);
  const steps = run.steps.filter((step) => step.state === 'pending');
  play(mock, record, [
    () =>
      print(
        mock,
        record,
        null,
        `${run.kind === 'rollback' ? 'Rolling back' : 'Activating'} on ${labelOf(run)}\n`,
      ),
    ...steps.flatMap((step) => stepTicks(mock, record, step)),
    () => {
      finish(mock, record, 'succeeded');
      return false;
    },
  ]);
}

const waiting = (record: RunRecord): boolean => record.run.state === 'awaitingApproval';

const notWaiting = (deployId: string) =>
  refusal('INVALID_INPUT', 'notWaiting', `Deploy ${deployId} isn’t waiting for approval`);

/** PREVIEW_REQUIRED, as every approval in the suite: the plan the user saw isn't the one that would run. */
const stalePlan = (target: string, reason: PreviewRequiredData['reason']) =>
  suiteError(
    'PREVIEW_REQUIRED',
    reason === 'expired' ? 'The plan is older than 15 minutes' : 'The plan has changed since you saw it',
    {
      hint: 'Refresh the plan, then approve it.',
      data: { riskClass: 'deploy', target, reason } satisfies PreviewRequiredData,
    },
  );

/** Walks the `deploy` rung for the plan with `planHash`; then activation runs (§3.6). */
async function approve(
  mock: MockState,
  record: RunRecord,
  planHash: string,
  origin: OriginPort,
  signal?: AbortSignal,
): Promise<{ approvalId: string }> {
  const { run } = record;
  const plan = run.plan;
  if (!waiting(record) || record.approving || plan === null) throw notWaiting(run.deployId);
  const target = labelOf(run);
  if (planHash !== plan.hash) throw stalePlan(target, 'mismatch');
  if (mock.now().getTime() > Date.parse(plan.expiresAt)) throw stalePlan(target, 'expired');
  record.approving = true;
  try {
    const { approvalId } = await requireApproval(
      mock,
      {
        applet: 'deploy',
        riskClass: 'deploy',
        target,
        context: { projectId: run.projectId, environmentKey: run.environmentKey },
        previewHash: plan.hash,
        summary: approvalSummary(plan, target),
        link: deployLink(record),
      },
      origin,
      signal,
      { atLeast: plan.rung.rung },
    );
    // The run may have been cancelled while the prompt was open.
    if (!waiting(record)) throw notWaiting(run.deployId);
    activate(mock, record, approvalId);
    return { approvalId };
  } catch (error) {
    // A cancelled prompt used the preview up: register it again while the plan is valid (§3.6, step 2).
    if (waiting(record)) registerPlan(mock, record);
    throw error;
  } finally {
    record.approving = false;
  }
}

/** The plan is ready: the run waits for approval, or goes on by itself on an `allow` rung (§3.6, step 6). */
async function deliverPlan(mock: MockState, record: RunRecord): Promise<void> {
  const { run } = record;
  const plan = await buildPlan(mock, record);
  if (run.state !== 'preparing') return; // cancelled meanwhile
  run.plan = plan;
  run.state = 'awaitingApproval';
  for (const [, folder] of legFolders(mock, record))
    if (folder.lock?.deployId === run.deployId) folder.lock.state = 'prepared';
  setLegs(record, 'prepared', ['preparing']);
  registerPlan(mock, record);
  changed(mock, record);
  if (plan.rung.rung !== 'allow' || record.origin === null) return notify(mock, record, 'waiting');
  try {
    await approve(mock, record, plan.hash, record.origin);
  } catch {
    notify(mock, record, 'waiting');
  }
}

// ── Methods ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface NewRun {
  kind: DeployRunKind;
  ref: string;
  branch: string | null;
  sha: string | null;
  commitSubject: string | null;
  releaseId: string | null;
  previousReleaseId: string | null;
  steps: DeployPlanStep[];
}

/** A run of the target as it starts: preparing, every step pending. */
export function newRun(target: UsableTarget, input: NewRun, deployId: string, startedAt: string): DeployRun {
  const { project, environment, server, servers, settings, recipe } = target;
  return {
    deployId,
    projectId: project.id,
    environmentKey: environment.key,
    kind: input.kind,
    strategy: recipe.strategy,
    serverId: server.id,
    serverName: server.name,
    path: settings.path,
    branch: input.branch,
    sha: input.sha,
    commitSubject: input.commitSubject,
    releaseId: input.releaseId,
    state: 'preparing',
    startedAt,
    finishedAt: null,
    failedStep: null,
    revertedTo: null,
    live: false,
    ref: input.ref,
    previousReleaseId: input.previousReleaseId,
    approvalId: null,
    steps: input.steps.map(pendingStep),
    plan: null,
    failedTail: null,
    error: null,
    servers: [],
    serverCount: servers.length,
    partial: false,
  };
}

/**
 * Each Server's leg as the run starts: the migrate Server's with the run's releases, the others' from their own folders
 * (or `releases`, a rollback's release per Server).
 */
function newLegs(
  mock: MockState,
  target: UsableTarget,
  run: DeployRun,
  releases?: ReadonlyMap<string, string>,
): RunLeg[] {
  return target.servers.map((server, n) => {
    const folder = deployFolder(mock, server.id, run.path);
    return {
      serverId: server.id,
      serverName: server.name,
      migrate: n === 0,
      state: 'pending',
      releaseId: releases?.get(server.id) ?? run.releaseId,
      previousReleaseId:
        n === 0 || run.previousReleaseId === null
          ? run.previousReleaseId
          : (currentRelease(folder)?.releaseId ?? null),
      failedStep: null,
      revertedTo: null,
      live: false,
    };
  });
}

/** What the mock keeps about a run; `origin` is null for a seeded one. */
export function newRecord(
  mock: MockState,
  target: UsableTarget,
  run: DeployRun,
  origin: OriginPort | null,
  releases?: ReadonlyMap<string, string>,
): RunRecord {
  const { project, environment, server, recipe } = target;
  return {
    run,
    seq: 0,
    serverId: server.id,
    legs: newLegs(mock, target, run, releases),
    labels: {
      project: project.name,
      linkProject: project.fileName ?? project.name,
      environment: environment.name,
    },
    recipe,
    environmentBranch: target.branch,
    origin,
    watchers: new Map(),
    log: '',
    timers: new Set(),
    approving: false,
    recorded: false,
    pending: [],
    failAt: null,
    previewFails: false,
  };
}

/**
 * A new run of this window's, holding every Server's lock. The `mock/fail-*` refs make one step fail; on several
 * Servers, `mock/fail-health` fails only the last Server's health check, after every Server switched.
 */
function createRun(
  mock: MockState,
  target: UsableTarget,
  input: NewRun,
  origin: OriginPort,
  releases?: ReadonlyMap<string, string>,
): RunRecord {
  const { recipe } = target;
  const run = newRun(target, input, mock.id(), mock.iso());
  const record = newRecord(mock, target, run, origin, releases);
  const ids = run.steps.map((step) => step.id);
  const lastBuild = ids.filter((id) => id.startsWith('build:') || id.startsWith('steps:')).at(-1) ?? null;
  if (input.kind === 'deploy' && recipe.strategy === 'releases' && recipe.repository === null)
    record.failAt = 'fetch';
  else if (input.ref === 'mock/fail-build') record.failAt = lastBuild;
  else if (input.ref === 'mock/fail-health' && ids.includes('health')) record.failAt = 'health';
  record.previewFails = input.ref === 'mock/fail-preview' && ids.includes('pretend');
  const preparing = input.kind === 'deploy' && recipe.strategy === 'releases';
  for (const [, folder] of legFolders(mock, record))
    folder.lock = {
      deployId: run.deployId,
      by: DEPLOY_USER,
      state: preparing ? 'preparing' : 'prepared',
      since: run.startedAt,
      ownerGone: false,
    };
  setLegs(record, preparing ? 'preparing' : 'pending');
  addRun(mock, record);
  return record;
}

/** DEPLOY_LOCKED when any of the target's Servers is locked: no leg starts. */
function refuseAnyLocked(mock: MockState, target: UsableTarget): void {
  for (const server of target.servers)
    refuseLocked(
      deployFolder(mock, server.id, target.settings.path),
      `${server.name}:${target.settings.path}`,
    );
}

/** deploy.start: prepare on timers, then the plan; the script strategy plans straight away (§3.4). */
export async function startDeploy(
  mock: MockState,
  params: { projectId: string; environmentKey: string; ref?: string },
  origin: OriginPort,
): Promise<{ deployId: string }> {
  const target = usableTarget(mock, params.projectId, params.environmentKey, 'approved');
  const folder = deployFolder(mock, target.server.id, target.settings.path);
  refuseAnyLocked(mock, target);
  const ref = params.ref ?? target.branch;
  const script = target.recipe.strategy === 'script';
  const head = branchCommits(ref, mock.now().getTime())[0]!;
  const record = createRun(
    mock,
    target,
    {
      kind: 'deploy',
      ref,
      branch: isSha(ref) ? null : ref,
      sha: script ? head.sha : null,
      commitSubject: script ? head.subject : null,
      releaseId: null,
      previousReleaseId: script ? null : (currentRelease(folder)?.releaseId ?? null),
      steps: script
        ? scriptSteps(target.recipe)
        : [...prepareSteps(target.recipe), ...activateSteps(target.recipe)],
    },
    origin,
  );
  if (script) await deliverPlan(mock, record);
  else {
    changed(mock, record);
    const prepare = record.run.steps.filter((step) => step.stage === 'prepare');
    play(mock, record, [
      () => print(mock, record, null, `Preparing ${ref} on ${target.label}\n`),
      ...prepare.flatMap((step) => stepTicks(mock, record, step)),
      () => {
        void deliverPlan(mock, record);
        return false;
      },
    ]);
  }
  return { deployId: record.run.deployId };
}

/** deploy.rollback's params: exactly one of `releaseId`, `undoDeployId` and `toDeployId` (the schema checks). */
type RollbackParams = {
  projectId: string;
  environmentKey: string;
  releaseId?: string;
  undoDeployId?: string;
  toDeployId?: string;
};

/**
 * The kept release each Server goes back to (deploy Phase 2 plan §3.7): the one named, or each Server's from before
 * (`undoDeployId`, Roll back all) or of (`toDeployId`) a deploy of this environment.
 */
function rollbackReleases(
  mock: MockState,
  target: UsableTarget,
  params: RollbackParams,
): Map<string, DeployRelease> {
  const { project, environment, settings } = target;
  const wanted = new Map<string, string | null>();
  if (params.releaseId !== undefined)
    for (const server of target.servers) wanted.set(server.id, params.releaseId);
  else {
    const deployId = params.undoDeployId ?? params.toDeployId ?? '';
    const from = runRecord(mock, deployId);
    if (from.run.projectId !== project.id || from.run.environmentKey !== environment.key)
      throw suiteError('NOT_FOUND', `Deploy ${deployId} not found in ${project.name} · ${environment.name}`);
    for (const server of target.servers) {
      const leg = from.legs.find((l) => l.serverId === server.id);
      wanted.set(
        server.id,
        leg === undefined ? null : params.undoDeployId !== undefined ? leg.previousReleaseId : leg.releaseId,
      );
    }
  }
  const releases = new Map<string, DeployRelease>();
  for (const server of target.servers) {
    const id = wanted.get(server.id) ?? null;
    const release = deployFolder(mock, server.id, settings.path).releases.find(
      (r) => r.releaseId === id && r.activatedAt !== null,
    );
    if (!release)
      throw refusal(
        'NOT_FOUND',
        'releaseMissing',
        `${server.name}:${settings.path} keeps no release ${id ?? 'to go back to'}`,
      );
    releases.set(server.id, release);
  }
  if ([...releases.values()].every((release) => release.current))
    throw refusal(
      'INVALID_INPUT',
      'alreadyLive',
      `${releases.get(target.server.id)?.releaseId ?? ''} is already live`,
    );
  return releases;
}

/** deploy.rollback: switches every Server back to a kept release; its plan is ready at once (§3.7). */
export async function startRollback(
  mock: MockState,
  params: RollbackParams,
  origin: OriginPort,
): Promise<{ deployId: string }> {
  const target = usableTarget(mock, params.projectId, params.environmentKey, 'approved');
  if (target.recipe.strategy === 'script')
    throw refusal('INVALID_INPUT', 'noReleases', 'The script strategy keeps no releases to roll back to');
  refuseAnyLocked(mock, target);
  const releases = rollbackReleases(mock, target, params);
  const release = releases.get(target.server.id)!;
  const folder = deployFolder(mock, target.server.id, target.settings.path);
  const record = createRun(
    mock,
    target,
    {
      kind: 'rollback',
      ref: release.releaseId,
      branch: release.branch,
      sha: release.sha,
      commitSubject:
        release.sha === null
          ? null
          : (commitOn(release.branch, release.sha, mock.now().getTime())?.subject ?? null),
      releaseId: release.releaseId,
      previousReleaseId: currentRelease(folder)?.releaseId ?? null,
      steps: rollbackSteps(target.recipe),
    },
    origin,
    new Map([...releases].map(([serverId, kept]) => [serverId, kept.releaseId])),
  );
  await deliverPlan(mock, record);
  return { deployId: record.run.deployId };
}

export function approveDeploy(
  mock: MockState,
  params: { deployId: string; planHash: string },
  origin: OriginPort,
  signal: AbortSignal,
): Promise<{ approvalId: string }> {
  return approve(mock, runRecord(mock, params.deployId), params.planHash, origin, signal);
}

/** deploy.refreshPlan: a new plan, with a new hash, for the prepared release, valid another 15 minutes. */
export async function refreshPlan(mock: MockState, deployId: string): Promise<DeployPlan> {
  const record = runRecord(mock, deployId);
  if (!waiting(record)) throw notWaiting(deployId);
  const plan = await buildPlan(mock, record);
  if (!waiting(record)) throw notWaiting(deployId);
  record.run.plan = plan;
  registerPlan(mock, record);
  return structuredClone(plan);
}

/** deploy.cancel: discards a run waiting for approval, cancels one that runs (§3.7). */
export function cancelDeploy(mock: MockState, deployId: string): void {
  const record = runRecord(mock, deployId);
  const { run } = record;
  if (isFinal(run.state))
    throw refusal('INVALID_INPUT', 'alreadyFinished', `Deploy ${deployId} already ${run.state}`);
  if (waiting(record)) return finish(mock, record, 'discarded');
  print(mock, record, null, 'Cancelled\n');
  finish(mock, record, 'cancelled');
}

/** Breaking the lock of a prepared deploy discards it (§3.6). */
export function discardRun(mock: MockState, deployId: string): void {
  const record = deployStore(mock).runs.get(deployId);
  if (record && !isFinal(record.run.state)) finish(mock, record, 'discarded');
}
