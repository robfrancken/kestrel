import { randomUUID } from 'node:crypto';

import {
  DEPLOY_FAILED_TAIL_MAX_BYTES,
  isSuiteError,
  stricterRung,
  suiteError,
  type DeployLockedData,
  type DeployPlan,
  type DeployRun,
  type DeployRunState,
  type DeployRunSummary,
  type SuiteError,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { Protection } from '#core/runtime/protection';
import { notImplemented, type CoreServices, type OriginPort } from '#core/services';
import type { StoredDeployRun } from '#core/store/types';
import {
  abandoned,
  applyStageEvent,
  errorOf,
  isFinal,
  liveReleaseOf,
  lockState,
  notWaiting,
  SHA,
  sleep,
  stalePlan,
  TAIL_LINES,
  type ActiveRun,
} from './active';
import type { DeployBackend } from './backend';
import { createRunChannel, type ChannelTiming } from './channel';
import {
  activateSteps,
  approvalSummary,
  commitsShown,
  finishPlan,
  pendingStep,
  planMigrations,
  prepareSteps,
  recipeChanged,
  recipeText,
  rollbackSteps,
  scriptSteps,
  serverReaches,
} from './plan';
import type { ResolvedDeployRecipe } from './recipe';
import { recipeApproved } from './recipe-approval';
import { createRunRecords } from './records';
import { lockedError, refusal } from './refusals';
import { newMarker } from './remote';
import { deployRunDir } from './runner/layout';
import type { ServerDeployState, StageHandle, StageName, StageOutcome, StageScript } from './runner/types';
import { readLog } from './server';
import { tailUtf8 } from './text';
import { deployLink, type DeployRecorder } from './timeline';
import { rungInfo, usableTarget, type TargetDeps, type UsableTarget } from './targets';

// Deploys, rollbacks and their runs (deploy applet design §3.4–§3.8; DEPLOY-4 to DEPLOY-13). A run is one stage
// sequence on one Server, driven by WP 15.2's runner: deploy.start uploads and starts the prepare stage (changing
// nothing live) and answers once it runs; its end builds the plan, whose hash covers the stage that the one approval
// starts (activate, a rollback or a script), built before the approval. Every stage that runs recipe lines runs only
// once main approved the recipe (D3 as changed by the review of #147). The core follows each stage's events into the
// run's record, the windows and, at its end, the timeline and notifications. A dropped connection re-attaches at the
// byte offset with backoff; a run the core lost (a restart, a Server it can't reach) is `detached` until
// deploy.runs.get re-attaches. Logs carry deploy ids, step ids, states, exit codes and error codes, never output.

export type DeployStartParams = { projectId: string; environmentKey: string; ref?: string };
export type DeployRollbackParams = { projectId: string; environmentKey: string; releaseId: string };

export interface DeployRuns {
  start(params: DeployStartParams, origin: OriginPort, signal?: AbortSignal): Promise<{ deployId: string }>;
  rollback(
    params: DeployRollbackParams,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<{ deployId: string }>;
  approve(
    params: { deployId: string; planHash: string },
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<{ approvalId: string }>;
  refreshPlan(deployId: string, origin: OriginPort): Promise<DeployPlan>;
  cancel(deployId: string, origin: OriginPort): Promise<void>;
  list(params: { projectId: string; environmentKey?: string; cursor?: string; limit: number }): {
    runs: DeployRunSummary[];
    nextCursor: string | null;
  };
  /** The run; a detached one re-attaches first. */
  get(deployId: string, origin: OriginPort): Promise<DeployRun>;
  watch(deployId: string, origin: OriginPort, on: boolean): void;
  /** The log on the run's Server (the migrate one), or on one of its legs' (`serverId`); NOT_FOUND `notLinked` else. */
  log(
    deployId: string,
    offset: number,
    origin: OriginPort,
    serverId?: string,
  ): Promise<{ text: string; nextOffset: number; complete: boolean }>;
  lastRun(projectId: string, environmentKey: string): DeployRunSummary | null;
  /** Deploy Phase 2 plan §3.9: this machine's newest runs across Projects, for Home. */
  recent(limit: number): { runs: DeployRunSummary[] };
  /** This machine's run holding the lock on that Server path, as DEPLOY_LOCKED reports it. */
  localLock(serverId: string, path: string): Omit<DeployLockedData, 'reason'> | null;
  /** Its lock was broken (deploy.lock.break): a waiting run of this machine's is discarded. */
  lockBroken(deployId: string): void;
  releaseOrigin(origin: OriginPort): void;
  closeAll(): void;
}

export interface DeployRunsDeps {
  services: Pick<CoreServices, 'store' | 'events' | 'logger'>;
  targets: TargetDeps;
  protection: Pick<Protection, 'requireApproval' | 'registerPreview' | 'effective'>;
  recorder: DeployRecorder;
  backend: DeployBackend;
  /** Who deploys from this machine (D12). */
  by: string;
  now?: () => Date;
  timing?: ChannelTiming;
  /** The waits between reconnecting after a dropped connection; past the last one the run is detached (§3.7). */
  reconnectMs?: readonly number[];
  /** How long past the recipe's timeout the core waits for a stage's end before it stops the stage itself (§3.7). */
  graceMs?: number;
}

const RECONNECT_MS = [1000, 2000, 4000, 8000, 16000, 30000];
const GRACE_MS = 2 * 60 * 1000;
/** How long deploy.cancel waits for the stage to end after the runner's cancel (which waits up to 10 s itself). */
const CANCEL_WAIT_MS = 30_000;
export function createDeployRuns(deps: DeployRunsDeps): DeployRuns {
  const { services, backend } = deps;
  const { store, logger } = services;
  const now = deps.now ?? (() => new Date());
  const reconnectMs = deps.reconnectMs ?? RECONNECT_MS;
  const graceMs = deps.graceMs ?? GRACE_MS;
  const active = new Map<string, ActiveRun>();
  const records = createRunRecords({ store, logger });
  const { summaryOf, view } = records;
  const persist = (a: ActiveRun): void => records.save(a.run, a.recipe);
  const attaching = new Map<string, Promise<ActiveRun>>();

  // A core that restarted lost every run it was following: deploy.runs.get re-attaches them (§3.7).
  for (const stored of store.deployRuns.unfinished())
    store.deployRuns.put({ ...stored, run: { ...stored.run, state: 'detached' } });

  // ── Runs in memory ────────────────────────────────────────────────────────────────────────────────────────────

  function createActive(
    target: Pick<UsableTarget, 'environment' | 'project' | 'label'> & {
      serverId: string;
      recipe: ResolvedDeployRecipe;
      environmentBranch: string;
    },
    run: DeployRun,
    origin: OriginPort | null,
  ): ActiveRun {
    let settle = (): void => undefined;
    const done = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const a: ActiveRun = {
      run,
      serverId: target.serverId,
      recipe: target.recipe,
      environmentBranch: target.environmentBranch,
      labels: {
        project: target.project.name,
        linkProject: target.project.fileName ?? target.project.name,
        environment: target.environment.name,
      },
      label: target.label,
      origin,
      channel: createRunChannel({
        events: services.events,
        deployId: run.deployId,
        origin,
        summary: () => summaryOf(a.run),
        ...(deps.timing ? { timing: deps.timing } : {}),
      }),
      session: null,
      handle: null,
      stage: null,
      next: null,
      migrations: null,
      commits: null,
      liveRelease: null,
      leavingMigrations: 0,
      auto: true,
      approving: false,
      stopping: false,
      recorded: false,
      tails: new Map(),
      timer: null,
      closed: false,
      done,
      settle,
    };
    return a;
  }

  const newRun = (
    target: UsableTarget,
    input: Pick<
      DeployRun,
      'kind' | 'ref' | 'branch' | 'sha' | 'commitSubject' | 'releaseId' | 'previousReleaseId' | 'steps'
    >,
  ): DeployRun => ({
    deployId: `dep_${randomUUID()}`,
    projectId: target.project.id,
    environmentKey: target.environment.key,
    strategy: target.recipe.strategy,
    serverId: target.server.id,
    serverName: target.server.name,
    path: target.settings.path,
    state: 'preparing',
    startedAt: now().toISOString(),
    finishedAt: null,
    failedStep: null,
    revertedTo: null,
    live: false,
    approvalId: null,
    plan: null,
    failedTail: null,
    error: null,
    // Deploy Phase 2 plan §3.7: one Server until WP 15.9 runs a leg per Server.
    servers: [],
    serverCount: 1,
    partial: false,
    ...input,
  });

  // ── Sessions and stages ───────────────────────────────────────────────────────────────────────────────────────

  const session = (a: ActiveRun, origin: OriginPort, signal?: AbortSignal): Promise<SshSession> => {
    a.session ??= backend.open(a.serverId, origin, signal).catch((error: unknown) => {
      a.session = null;
      throw error;
    });
    return a.session;
  };

  const closeSession = (a: ActiveRun): void => {
    const opened = a.session;
    a.session = null;
    void opened?.then((s) => s.close()).catch(() => undefined);
  };

  /** What a stage script inserts (15.2's StageInput). The script strategy fetches nothing: its path stands in. */
  function stageScript(a: ActiveRun, stage: StageName, migrationCount = 0): StageScript {
    const { run, recipe } = a;
    const { strategy, repository, ...rest } = recipe;
    return backend.script({
      stage,
      deployId: run.deployId,
      marker: newMarker(),
      path: run.path,
      strategy,
      recipe: { ...rest, repository: repository ?? run.path },
      environmentKey: run.environmentKey,
      branch: run.branch ?? a.environmentBranch,
      ref: stage === 'rollback' ? (run.releaseId ?? '') : (run.ref ?? a.environmentBranch),
      releaseId: stage === 'activate' || stage === 'rollback' ? run.releaseId : null,
      sha: stage === 'activate' ? run.sha : null,
      by: deps.by,
      startedAt: run.startedAt,
      migrationCount,
    });
  }

  /** The recipe this run resolved is still one main approved for its environment (the review of #151's gate). */
  const recipeStillApproved = (a: ActiveRun): boolean =>
    recipeApproved(store, {
      projectId: a.run.projectId,
      environmentKey: a.run.environmentKey,
      serverIds: [a.serverId],
      path: a.run.path,
      recipe: a.recipe,
    });

  /**
   * Refuses when the run's Server and path are no longer its environment's (relinked to another Server, another Server
   * added, or the path changed since the run started): approving would deploy where the environment no longer points
   * (review of #154).
   */
  async function refuseMovedTarget(a: ActiveRun): Promise<void> {
    const target = await usableTarget(deps.targets, a.run.projectId, a.run.environmentKey, 'approved');
    if (target.servers.length !== 1 || target.server.id !== a.serverId || target.settings.path !== a.run.path)
      throw refusal(
        'DEPLOY_TARGET_INVALID',
        'recipeNotApproved',
        `${a.labels.environment} deploys to ${target.label} now, not ${a.label}`,
        'Start the deploy again.',
      );
  }

  async function launch(a: ActiveRun, script: StageScript, origin: OriginPort): Promise<void> {
    const handle = await backend.runner.start({ session: await session(a, origin), script });
    a.handle = handle;
    a.stage = script.stage;
    if (a.stopping) void handle.cancel().catch(() => undefined);
    void follow(a, handle);
  }

  function armTimer(a: ActiveRun): void {
    if (a.timer) clearTimeout(a.timer);
    a.timer = setTimeout(
      () => {
        logger.warn('A deploy stage ran past its timeout', { deployId: a.run.deployId, stage: a.stage });
        void a.handle
          ?.cancel()
          .catch(() => undefined)
          .finally(() =>
            finish(a, 'failed', {
              error: suiteError('TIMEOUT', `The ${a.stage ?? 'deploy'} stage ran past its timeout`),
            }),
          );
      },
      a.recipe.timeoutMinutes * 60 * 1000 + graceMs,
    );
    a.timer.unref?.();
  }

  const clearTimer = (a: ActiveRun): void => {
    if (a.timer) clearTimeout(a.timer);
    a.timer = null;
  };

  /** Follows a stage to its end; a dropped connection re-attaches at the byte offset (§3.7). */
  async function follow(a: ActiveRun, handle: StageHandle): Promise<void> {
    armTimer(a);
    try {
      for await (const event of handle.events) {
        if (a.closed || a.handle !== handle) return;
        if (event.type === 'stage') {
          clearTimer(a);
          a.handle = null;
          await stageEnded(a, event.outcome).catch((error: unknown) =>
            finish(a, 'failed', { error: errorOf(error) }),
          );
          return;
        }
        applyStageEvent(a, event, persist);
      }
      throw suiteError('CONNECTION_LOST', 'The deploy’s log ended without its outcome', { retryable: true });
    } catch (error) {
      clearTimer(a);
      if (a.closed || a.handle !== handle) return;
      a.handle = null;
      await reconnect(a, handle.offset(), error);
    }
  }

  async function reconnect(a: ActiveRun, offset: number, error: unknown): Promise<void> {
    const stage = a.stage;
    logger.info('Lost the connection to a deploy', {
      deployId: a.run.deployId,
      code: isSuiteError(error) ? error.code : undefined,
    });
    closeSession(a);
    for (const wait of reconnectMs) {
      await sleep(wait);
      if (a.closed || isFinal(a.run.state)) return;
      const origin = a.origin;
      if (origin === null || stage === null) break;
      try {
        const handle = await backend.runner.attach({
          session: await session(a, origin),
          runDir: deployRunDir(a.run.path, a.run.strategy, a.run.deployId),
          stage,
          fromOffset: offset,
        });
        a.handle = handle;
        void follow(a, handle);
        return;
      } catch {
        closeSession(a);
      }
    }
    detach(a, error);
  }

  /** The core lost the run: deploy.runs.get re-attaches it (§3.7). */
  function detach(a: ActiveRun, error: unknown): void {
    clearTimer(a);
    a.run.state = 'detached';
    a.run.error = isSuiteError(error)
      ? errorOf(error)
      : { code: 'CONNECTION_LOST', message: 'Lost contact with the Server', retryable: true };
    persist(a);
    a.channel.changed();
    a.channel.flush();
    active.delete(a.run.deployId);
    closeSession(a);
    a.settle();
  }

  async function stageEnded(a: ActiveRun, outcome: StageOutcome): Promise<void> {
    a.channel.flush();
    const stage = a.stage;
    const failed = { failedStep: outcome.failedStep, revertedTo: outcome.revertedTo, live: outcome.live };
    switch (outcome.result) {
      case 'ok':
        if (stage === 'prepare') return deliverPlan(a, a.auto ? a.origin : null);
        return finish(a, 'succeeded', { live: outcome.live });
      case 'locked':
        return finish(a, 'failed', { error: await lockedNow(a) });
      case 'cancelled':
        return finish(a, 'cancelled', { live: outcome.live });
      case 'timeout':
        return finish(a, 'failed', {
          ...failed,
          error: suiteError(
            'TIMEOUT',
            `The ${stage ?? 'deploy'} stage ran past ${a.recipe.timeoutMinutes} minutes`,
          ),
        });
      case 'failed':
        return finish(a, 'failed', {
          ...failed,
          error: suiteError(
            'TOOL_FAILED',
            `${outcome.failedStep ?? stage ?? 'The deploy'} exited with code ${outcome.exitCode ?? 'unknown'}`,
          ),
        });
    }
  }

  /** DEPLOY_LOCKED with the lock's owner, read from the server (§3.7). */
  async function lockedNow(a: ActiveRun): Promise<SuiteError> {
    if (a.origin !== null)
      try {
        const state = await backend.runner.read({
          session: await session(a, a.origin),
          path: a.run.path,
          strategy: a.run.strategy,
        });
        if (state.lock) return errorOf(lockedError(state.lock, a.label));
        if (state.otherLock) return errorOf(lockedError(state.otherLock, a.label, 'other'));
      } catch {
        // The owner is unknown; the error still says the path is locked.
      }
    return {
      code: 'DEPLOY_LOCKED',
      message: `Another deploy holds the lock on ${a.label}`,
      retryable: false,
    };
  }

  // ── Plans and approval ────────────────────────────────────────────────────────────────────────────────────────

  /** The stage the approval starts. */
  const nextStage = (a: ActiveRun): StageName =>
    a.run.kind === 'rollback' ? 'rollback' : a.recipe.strategy === 'script' ? 'script' : 'activate';

  /** The run's plan as it stands now, with a new hash, and the stage script it binds. */
  async function buildPlan(a: ActiveRun): Promise<DeployPlan> {
    const { run, recipe } = a;
    const stage = nextStage(a);
    const migrations = planMigrations(recipe, run.kind, a.migrations);
    const script = stageScript(a, stage, migrations.status === 'pending' ? migrations.pending.length : 0);
    const rung = await rungInfo(deps.protection, run.projectId, run.environmentKey);
    const deploy = run.kind === 'deploy';
    const releases = recipe.strategy === 'releases';
    const last = deploy ? store.deployRuns.lastSucceeded(run.projectId, run.environmentKey) : null;
    const changes = deploy ? recipeChanged(last?.recipe ?? null, recipeText(recipe)) : null;
    const flagged = migrations.pending.some((m) => m.statements.some((s) => s.flags.length > 0));
    const previous =
      run.previousReleaseId === null || !releases
        ? null
        : {
            releaseId: run.previousReleaseId,
            sha: a.liveRelease?.releaseId === run.previousReleaseId ? a.liveRelease.sha : null,
          };
    const plan = finishPlan(
      {
        kind: run.kind,
        ref: run.ref ?? run.releaseId ?? '',
        commit: deploy && releases ? (a.commits?.commit ?? null) : null,
        ...(deploy && releases && a.commits
          ? commitsShown(a.commits.commits, a.commits.more)
          : { commits: [], moreCommits: 0 }),
        previous,
        releaseId: releases ? run.releaseId : null,
        migrations,
        steps: run.steps
          .filter((step) => step.stage === stage)
          .map(({ id, stage: of, command }) => ({ id, stage: of, command })),
        warnings: [
          deploy && run.ref !== null && run.ref !== a.environmentBranch && 'notEnvironmentBranch',
          flagged && 'destructiveMigrations',
          releases && recipe.healthCheck === null && 'noHealthCheck',
          (migrations.status === 'notPreviewed' || migrations.status === 'failed') && 'noMigrationPreview',
          changes !== null && 'recipeChanged',
          !deploy && a.leavingMigrations > 0 && 'migrationsNotUndone',
        ],
        serverReaches: deploy ? serverReaches(recipe) : [],
        // A failed preview is approved at the typed rung at least; where the rung came from stays as it was.
        rung: migrations.status === 'failed' ? { ...rung, rung: stricterRung(rung.rung, 'typed') } : rung,
        recipeChanged: changes,
        // Deploy Phase 2 plan §5.3: one Server's plan (WP 15.9 lists several), no release gate before WP 15.8, and no
        // upload before the upload source.
        servers: [],
        gates: [],
        upload: null,
      },
      { serverId: a.serverId, path: run.path, recipe, script: script.text, servers: [] },
      now().getTime(),
    );
    a.next = script;
    return plan;
  }

  /** Registers the plan as the approval's preview (§3.6 step 2). */
  function registerPlan(a: ActiveRun): void {
    const { plan } = a.run;
    if (plan === null) return;
    try {
      deps.protection.registerPreview({
        applet: 'deploy',
        riskClass: 'deploy',
        target: a.label,
        payloadHash: plan.hash,
        summary: approvalSummary(plan, a.label),
      });
    } catch (error) {
      logger.warn('A deploy plan could not register its preview', {
        deployId: a.run.deployId,
        error: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  /** The plan is ready: the run waits for approval, or goes on by itself on an `allow` rung (§3.6 step 6). */
  async function deliverPlan(a: ActiveRun, origin: OriginPort | null): Promise<void> {
    const plan = await buildPlan(a);
    if (a.run.state !== 'preparing' || a.closed) return; // cancelled meanwhile
    a.run.plan = plan;
    a.run.state = 'awaitingApproval';
    persist(a);
    registerPlan(a);
    a.channel.changed();
    if (plan.rung.rung !== 'allow' || origin === null)
      return deps.recorder.notify(view(a.run), a.labels, 'waiting');
    try {
      await approveActive(a, plan.hash, origin);
    } catch (error) {
      logger.info('A deploy waits for approval', {
        deployId: a.run.deployId,
        code: isSuiteError(error) ? error.code : undefined,
      });
      if (a.run.state === 'awaitingApproval') deps.recorder.notify(view(a.run), a.labels, 'waiting');
    }
  }

  /** Walks the `deploy` rung for the plan with `planHash`, then starts the stage it binds (§3.6). */
  async function approveActive(
    a: ActiveRun,
    planHash: string,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<{ approvalId: string }> {
    const { run } = a;
    const plan = run.plan;
    if (run.state !== 'awaitingApproval' || a.approving || plan === null || a.next === null)
      throw notWaiting(run.deployId);
    if (planHash !== plan.hash) throw stalePlan(a.label, 'mismatch');
    if (now().getTime() > Date.parse(plan.expiresAt)) throw stalePlan(a.label, 'expired');
    if (!recipeStillApproved(a))
      throw refusal('DEPLOY_TARGET_INVALID', 'recipeNotApproved', `The recipe for ${a.label} isn’t approved`);
    a.approving = true;
    let approvalId: string;
    try {
      await refuseMovedTarget(a);
      ({ approvalId } = await deps.protection.requireApproval(
        {
          applet: 'deploy',
          riskClass: 'deploy',
          target: a.label,
          context: { projectId: run.projectId, environmentKey: run.environmentKey },
          previewHash: plan.hash,
          summary: approvalSummary(plan, a.label),
          link: deployLink(run, a.labels),
          atLeast: plan.rung.rung,
        },
        origin,
        signal,
      ));
      // The run may have been discarded, or its environment relinked, while the prompt was open.
      if (run.state !== 'awaitingApproval') throw notWaiting(run.deployId);
      await refuseMovedTarget(a);
    } catch (error) {
      // A cancelled prompt used the preview up: register it again while the plan is valid (§3.6 step 2).
      if (run.state === 'awaitingApproval' && now().getTime() <= Date.parse(plan.expiresAt)) registerPlan(a);
      throw error;
    } finally {
      a.approving = false;
    }
    run.approvalId = approvalId;
    run.state = 'running';
    a.recorded = true;
    deps.recorder.started(view(run), a.labels);
    persist(a);
    a.channel.changed();
    try {
      await launch(a, a.next, origin);
    } catch (error) {
      finish(a, 'failed', { error: errorOf(error) });
      throw error;
    }
    return { approvalId };
  }

  // ── Ending ────────────────────────────────────────────────────────────────────────────────────────────────────

  function finish(
    a: ActiveRun,
    state: Extract<DeployRunState, 'succeeded' | 'failed' | 'cancelled' | 'discarded'>,
    extras: { failedStep?: string | null; revertedTo?: string | null; live?: boolean; error?: unknown } = {},
  ): void {
    const { run } = a;
    if (isFinal(run.state)) return;
    clearTimer(a);
    const failedStep = extras.failedStep ?? null;
    for (const step of run.steps) {
      if (step.state !== 'running' && step.state !== 'pending') continue;
      step.state =
        step.id === failedStep
          ? 'failed'
          : state === 'cancelled' || state === 'discarded'
            ? 'cancelled'
            : 'skipped';
      a.channel.step(step);
    }
    run.state = state;
    run.finishedAt = now().toISOString();
    run.live = extras.live ?? run.live;
    run.failedStep = failedStep;
    run.revertedTo = extras.revertedTo ?? null;
    run.error = extras.error === undefined ? null : errorOf(extras.error);
    const tail = failedStep === null ? '' : (a.tails.get(failedStep) ?? '');
    run.failedTail = tail === '' ? null : tailUtf8(tail, DEPLOY_FAILED_TAIL_MAX_BYTES, TAIL_LINES);
    records.keepPlan(run.deployId, run.plan);
    active.delete(run.deployId);
    persist(a);
    records.prune(run.projectId);
    if (a.recorded) deps.recorder.finished(view(run), a.labels);
    if (state === 'succeeded') deps.recorder.notify(view(run), a.labels, 'finished');
    if (state === 'failed') deps.recorder.notify(view(run), a.labels, 'failed');
    a.channel.changed();
    a.channel.flush();
    closeSession(a);
    a.settle();
    logger.info('Deploy finished', {
      deployId: run.deployId,
      kind: run.kind,
      state,
      failedStep,
      code: run.error?.code,
    });
  }

  /** Discards a run waiting for approval: its prepared release and lock go (`cleanup`); nothing ran live. */
  async function discard(a: ActiveRun, origin: OriginPort): Promise<void> {
    const { run } = a;
    if (run.kind === 'deploy' && run.strategy === 'releases')
      await backend.runner.cleanup({
        session: await session(a, origin),
        path: run.path,
        strategy: run.strategy,
        deployId: run.deployId,
        releaseId: run.releaseId,
      });
    finish(a, 'discarded');
  }

  // ── Finding runs ──────────────────────────────────────────────────────────────────────────────────────────────

  /** This core's run, or a stored one (null when there is none). */
  const stored = (deployId: string): StoredDeployRun | null => store.deployRuns.get(deployId);

  /** The active run, re-attaching a detached one; NOT_FOUND for none, `whenFinished` for a finished one. */
  async function activeRun(
    deployId: string,
    origin: OriginPort,
    whenFinished: () => Error,
  ): Promise<ActiveRun> {
    const found = active.get(deployId);
    if (found) return found;
    const row = stored(deployId);
    if (!row) throw suiteError('NOT_FOUND', `Deploy ${deployId} not found`);
    if (row.run.state !== 'detached') throw whenFinished();
    return reattach(row, origin);
  }

  /** Follows a detached run again: its stage's log from byte 0 (step events are idempotent) or, unstarted, its plan. */
  function reattach(row: StoredDeployRun, origin: OriginPort): Promise<ActiveRun> {
    const deployId = row.run.deployId;
    let pending = attaching.get(deployId);
    if (pending) return pending;
    pending = (async () => {
      const { run } = row;
      if (run.serverId === null) throw suiteError('NOT_FOUND', `The Server of deploy ${deployId} is gone`);
      const project = await deps.targets.projects.get(run.projectId);
      const environment = project.environments.find((e) => e.key === run.environmentKey) ?? {
        key: run.environmentKey,
        name: run.environmentKey,
        tag: 'production' as const,
      };
      const recipe = JSON.parse(row.recipe) as ResolvedDeployRecipe;
      const a = createActive(
        {
          project,
          environment,
          label: `${run.serverName}:${run.path}`,
          serverId: run.serverId,
          recipe,
          environmentBranch: run.branch ?? run.ref ?? 'main',
        },
        { ...structuredClone(run), state: 'preparing', error: null, plan: null },
        origin,
      );
      a.auto = false;
      a.recorded = run.approvalId !== null;
      const stage: StageName =
        run.kind === 'rollback'
          ? 'rollback'
          : run.strategy === 'script'
            ? 'script'
            : run.approvalId !== null
              ? 'activate'
              : 'prepare';
      if (run.approvalId === null && stage !== 'prepare') {
        // Nothing ran on the server yet: the plan again.
        active.set(deployId, a);
        await deliverPlan(a, null);
        return a;
      }
      const handle = await backend.runner.attach({
        session: await session(a, origin),
        runDir: deployRunDir(run.path, run.strategy, deployId),
        stage,
        fromOffset: 0,
      });
      a.handle = handle;
      a.stage = stage;
      if (stage !== 'prepare') a.run.state = 'running';
      active.set(deployId, a);
      persist(a);
      a.channel.changed();
      void follow(a, handle);
      return a;
    })().finally(() => attaching.delete(deployId));
    attaching.set(deployId, pending);
    return pending;
  }

  /** DEPLOY_LOCKED when this machine already deploys to the path (the server's lock may not be taken yet). */
  function localLock(serverId: string, path: string): Omit<DeployLockedData, 'reason'> | null {
    for (const a of active.values())
      if (a.serverId === serverId && a.run.path === path && !isFinal(a.run.state))
        return { deployId: a.run.deployId, by: deps.by, state: lockState(a.run), since: a.run.startedAt };
    return null;
  }

  /**
   * Refuses a target this machine or the server says is locked; the server's state, read. The other strategy's lock
   * refuses even when abandoned, since only a deploy with that strategy discards it.
   */
  async function refuseLocked(target: UsableTarget, s: SshSession): Promise<ServerDeployState> {
    const state = await backend.runner.read({
      session: s,
      path: target.settings.path,
      strategy: target.recipe.strategy,
    });
    if (state.lock && !abandoned(state.lock, now().getTime())) throw lockedError(state.lock, target.label);
    if (state.otherLock) throw lockedError(state.otherLock, target.label, 'other');
    return state;
  }

  /** Creates the run as this machine's (so a second start sees the lock at once) and opens its session. */
  async function begin(
    target: UsableTarget,
    run: DeployRun,
    origin: OriginPort,
    signal: AbortSignal | undefined,
  ): Promise<{ a: ActiveRun; s: SshSession }> {
    const local = localLock(target.server.id, target.settings.path);
    if (local) throw lockedError(local, target.label);
    const a = createActive(
      { ...target, serverId: target.server.id, environmentBranch: target.branch },
      run,
      origin,
    );
    active.set(run.deployId, a);
    try {
      return { a, s: await session(a, origin, signal) };
    } catch (error) {
      active.delete(run.deployId);
      throw error;
    }
  }

  /** Deploy Phase 2 plan §3.7: an environment with several Servers deploys through the coordinated switch. */
  function refuseSeveral(target: UsableTarget): void {
    if (target.servers.length > 1) throw notImplemented('Deploying to several Servers', '15.9c');
  }

  /** A run that couldn't begin: forgotten, its session closed. */
  const abandon = (a: ActiveRun): void => {
    active.delete(a.run.deployId);
    closeSession(a);
  };

  // ── Methods ───────────────────────────────────────────────────────────────────────────────────────────────────

  return {
    async start(params, origin, signal) {
      const target = await usableTarget(deps.targets, params.projectId, params.environmentKey, 'approved');
      refuseSeveral(target);
      const { recipe } = target;
      const ref = params.ref ?? target.branch;
      const script = recipe.strategy === 'script';
      const run = newRun(target, {
        kind: 'deploy',
        ref,
        branch: SHA.test(ref) ? null : ref,
        sha: null,
        commitSubject: null,
        releaseId: null,
        previousReleaseId: null,
        steps: (script ? scriptSteps(recipe) : [...prepareSteps(recipe), ...activateSteps(recipe)]).map(
          pendingStep,
        ),
      });
      const { a, s } = await begin(target, run, origin, signal);
      try {
        a.liveRelease = liveReleaseOf(await refuseLocked(target, s));
        if (!script && recipe.repository === null) {
          // Nothing the server could fetch from: the run fails at `fetch` without touching the server.
          persist(a);
          finish(a, 'failed', {
            failedStep: 'fetch',
            error: suiteError('TOOL_FAILED', 'No repository to fetch from'),
          });
          return { deployId: run.deployId };
        }
        if (!script) {
          const handle = await backend.runner.start({ session: s, script: stageScript(a, 'prepare') });
          a.handle = handle;
          a.stage = 'prepare';
        }
      } catch (error) {
        abandon(a);
        throw error;
      }
      persist(a);
      records.prune(run.projectId);
      a.channel.changed();
      if (a.handle) void follow(a, a.handle);
      else await deliverPlan(a, origin);
      return { deployId: run.deployId };
    },

    async rollback(params, origin, signal) {
      const target = await usableTarget(deps.targets, params.projectId, params.environmentKey, 'approved');
      refuseSeveral(target);
      if (target.recipe.strategy === 'script')
        throw refusal('INVALID_INPUT', 'noReleases', 'The script strategy keeps no releases to roll back to');
      const run = newRun(target, {
        kind: 'rollback',
        ref: params.releaseId,
        branch: null,
        sha: null,
        commitSubject: null,
        releaseId: params.releaseId,
        previousReleaseId: null,
        steps: rollbackSteps(target.recipe).map(pendingStep),
      });
      const { a, s } = await begin(target, run, origin, signal);
      try {
        const state = await refuseLocked(target, s);
        const release = state.releases.find((r) => r.releaseId === params.releaseId);
        if (!release)
          throw refusal(
            'NOT_FOUND',
            'releaseMissing',
            `${target.label} keeps no release ${params.releaseId}`,
          );
        if (state.current === params.releaseId)
          throw refusal('INVALID_INPUT', 'alreadyLive', `${params.releaseId} is already live`);
        Object.assign(run, {
          branch: release.branch,
          sha: release.sha !== null && SHA.test(release.sha) ? release.sha : null,
          previousReleaseId: state.current,
        });
        a.liveRelease = liveReleaseOf(state);
        a.leavingMigrations = state.releases.find((r) => r.releaseId === state.current)?.migrationsRan ?? 0;
      } catch (error) {
        abandon(a);
        throw error;
      }
      persist(a);
      records.prune(run.projectId);
      a.channel.changed();
      await deliverPlan(a, origin);
      return { deployId: run.deployId };
    },

    async approve({ deployId, planHash }, origin, signal) {
      const a = await activeRun(deployId, origin, () => notWaiting(deployId));
      return approveActive(a, planHash, origin, signal);
    },

    async refreshPlan(deployId, origin) {
      const a = await activeRun(deployId, origin, () => notWaiting(deployId));
      const { run } = a;
      if (run.state !== 'awaitingApproval' || a.approving) throw notWaiting(deployId);
      const state = await backend.runner.read({
        session: await session(a, origin),
        path: run.path,
        strategy: run.strategy,
      });
      // The prepared release must still be there, under this run's lock; a rollback's release must still be kept.
      const prepared = run.kind === 'deploy' && run.strategy === 'releases';
      if (
        prepared &&
        (state.lock?.deployId !== deployId || !state.releases.some((r) => r.releaseId === run.releaseId))
      ) {
        finish(a, 'discarded');
        throw notWaiting(deployId);
      }
      if (run.kind === 'rollback') {
        if (!state.releases.some((r) => r.releaseId === run.releaseId))
          throw refusal('NOT_FOUND', 'releaseMissing', `${a.label} keeps no release ${run.releaseId ?? ''}`);
        run.previousReleaseId = state.current;
        a.liveRelease = liveReleaseOf(state);
        a.leavingMigrations = state.releases.find((r) => r.releaseId === state.current)?.migrationsRan ?? 0;
      }
      const plan = await buildPlan(a);
      if (run.state !== 'awaitingApproval') throw notWaiting(deployId);
      run.plan = plan;
      persist(a);
      registerPlan(a);
      a.channel.changed();
      return structuredClone(plan);
    },

    async cancel(deployId, origin) {
      const alreadyFinished = () =>
        refusal('INVALID_INPUT', 'alreadyFinished', `Deploy ${deployId} has already finished`);
      const a = await activeRun(deployId, origin, alreadyFinished);
      if (a.run.state === 'awaitingApproval') return discard(a, origin);
      a.stopping = true;
      if (a.handle) await a.handle.cancel();
      await Promise.race([a.done, sleep(CANCEL_WAIT_MS)]);
    },

    list({ projectId, environmentKey, cursor, limit }) {
      const page = store.deployRuns.list(projectId, {
        ...(environmentKey === undefined ? {} : { environmentKey }),
        ...(cursor === undefined ? {} : { after: cursor }),
        limit,
      });
      if (page === null) throw refusal('INVALID_INPUT', 'cursorExpired', 'That cursor is no longer valid');
      const last = page.runs.at(-1);
      return {
        runs: page.runs.map((row) => summaryOf(row.run)),
        nextCursor: page.more && last !== undefined ? last.run.deployId : null,
      };
    },

    async get(deployId, origin) {
      const found = active.get(deployId);
      if (found) return view(found.run);
      const row = stored(deployId);
      if (!row) throw suiteError('NOT_FOUND', `Deploy ${deployId} not found`);
      if (row.run.state === 'detached')
        try {
          return view((await reattach(row, origin)).run);
        } catch (error) {
          const run = { ...row.run, error: errorOf(error) };
          store.deployRuns.put({ ...row, run });
          return view({ ...run, plan: null });
        }
      return view({ ...row.run, plan: records.planOf(deployId) });
    },

    watch(deployId, origin, on) {
      const found = active.get(deployId);
      if (!found) {
        if (!stored(deployId)) throw suiteError('NOT_FOUND', `Deploy ${deployId} not found`);
        return;
      }
      if (on) found.channel.watch(origin);
      else found.channel.unwatch(origin.id);
    },

    async log(deployId, offset, origin, asked) {
      const run = active.get(deployId)?.run ?? stored(deployId)?.run;
      if (!run) throw suiteError('NOT_FOUND', `Deploy ${deployId} not found`);
      // Every leg's run folder has the same path on its own Server (deploy Phase 2 plan §3.7).
      if (asked !== undefined && asked !== run.serverId && !run.servers.some((leg) => leg.serverId === asked))
        throw refusal('NOT_FOUND', 'notLinked', `Deploy ${deployId} didn’t run on that Server`);
      const serverId = asked ?? run.serverId;
      if (serverId === null || !store.servers.get(serverId))
        throw suiteError('NOT_FOUND', `The Server of deploy ${deployId} is gone`);
      const s = await backend.open(serverId, origin);
      try {
        return await readLog(s, deployRunDir(run.path, run.strategy, deployId), offset, isFinal(run.state));
      } finally {
        await s.close();
      }
    },

    lastRun(projectId, environmentKey) {
      const row = store.deployRuns.list(projectId, { environmentKey, limit: 1 })?.runs[0];
      return row ? summaryOf(row.run) : null;
    },

    recent: (limit) => ({ runs: store.deployRuns.recent(limit).map((row) => summaryOf(row.run)) }),

    localLock,

    lockBroken(deployId) {
      const a = active.get(deployId);
      if (a && a.run.state === 'awaitingApproval') finish(a, 'discarded');
    },

    releaseOrigin(origin) {
      for (const a of active.values()) {
        a.channel.release(origin.id);
        if (a.origin?.id === origin.id) a.origin = null;
      }
    },

    closeAll() {
      // The stages go on on the server; the next core finds these runs detached.
      for (const a of active.values()) {
        a.closed = true;
        clearTimer(a);
        a.channel.flush();
        closeSession(a);
        a.settle();
      }
      active.clear();
    },
  };
}
