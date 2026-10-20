import {
  suiteError,
  type DeployPlan,
  type DeployPlanStep,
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
import { changed, finish, folderOf, isFinal, labelOf, play, print, refuseLocked, stepTicks } from './stage';
import { currentRelease, deployFolder, deployStore, type RunRecord } from './store';
import { usableTarget, type UsableTarget } from './target';

// Deploys and rollbacks in the mock (deploy applet design §3.4–§3.8): the same states, lock, approvals, plans and
// refusals as the core; stage.ts plays each stage on timers.

// ── Plans and approval ──────────────────────────────────────────────────────────────────────────────────────────

/** Runs the stage that needed the approval: activate, rollback or script. */
function activate(mock: MockState, record: RunRecord, approvalId: string): void {
  const { run } = record;
  run.approvalId = approvalId;
  run.state = 'running';
  const folder = folderOf(mock, record);
  if (folder.lock?.deployId === run.deployId) folder.lock.state = 'activating';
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
  const folder = folderOf(mock, record);
  if (folder.lock?.deployId === run.deployId) folder.lock.state = 'prepared';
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
  const { project, environment, server, settings, recipe } = target;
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
  };
}

/** What the mock keeps about a run; `origin` is null for a seeded one. */
export function newRecord(target: UsableTarget, run: DeployRun, origin: OriginPort | null): RunRecord {
  const { project, environment, server, recipe } = target;
  return {
    run,
    seq: 0,
    serverId: server.id,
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

/** A new run of this window's, holding the server lock. The `mock/fail-*` refs make one step fail. */
function createRun(mock: MockState, target: UsableTarget, input: NewRun, origin: OriginPort): RunRecord {
  const { server, settings, recipe } = target;
  const run = newRun(target, input, mock.id(), mock.iso());
  const record = newRecord(target, run, origin);
  const ids = run.steps.map((step) => step.id);
  const lastBuild = ids.filter((id) => id.startsWith('build:') || id.startsWith('steps:')).at(-1) ?? null;
  if (input.kind === 'deploy' && recipe.strategy === 'releases' && recipe.repository === null)
    record.failAt = 'fetch';
  else if (input.ref === 'mock/fail-build') record.failAt = lastBuild;
  else if (input.ref === 'mock/fail-health' && ids.includes('health')) record.failAt = 'health';
  record.previewFails = input.ref === 'mock/fail-preview' && ids.includes('pretend');
  deployFolder(mock, server.id, settings.path).lock = {
    deployId: run.deployId,
    by: DEPLOY_USER,
    state: input.kind === 'deploy' && recipe.strategy === 'releases' ? 'preparing' : 'prepared',
    since: run.startedAt,
    ownerGone: false,
  };
  addRun(mock, record);
  return record;
}

/** deploy.start: prepare on timers, then the plan; the script strategy plans straight away (§3.4). */
export async function startDeploy(
  mock: MockState,
  params: { projectId: string; environmentKey: string; ref?: string },
  origin: OriginPort,
): Promise<{ deployId: string }> {
  const target = usableTarget(mock, params.projectId, params.environmentKey, 'approved');
  const folder = deployFolder(mock, target.server.id, target.settings.path);
  refuseLocked(folder, target.label);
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

/** deploy.rollback: switches back to a kept release; its plan is ready at once (§3.7). */
export async function startRollback(
  mock: MockState,
  params: { projectId: string; environmentKey: string; releaseId: string },
  origin: OriginPort,
): Promise<{ deployId: string }> {
  const target = usableTarget(mock, params.projectId, params.environmentKey, 'approved');
  if (target.recipe.strategy === 'script')
    throw refusal('INVALID_INPUT', 'noReleases', 'The script strategy keeps no releases to roll back to');
  const folder = deployFolder(mock, target.server.id, target.settings.path);
  refuseLocked(folder, target.label);
  const release = folder.releases.find((r) => r.releaseId === params.releaseId && r.activatedAt !== null);
  if (!release)
    throw refusal('NOT_FOUND', 'releaseMissing', `${target.label} keeps no release ${params.releaseId}`);
  if (release.current) throw refusal('INVALID_INPUT', 'alreadyLive', `${params.releaseId} is already live`);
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
