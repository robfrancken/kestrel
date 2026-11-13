import { randomUUID } from 'node:crypto';

import {
  DEPLOY_FAILED_TAIL_MAX_BYTES,
  isSuiteError,
  stricterRung,
  suiteError,
  type DeployHistoryEntry,
  type DeployLockedData,
  type DeployPlan,
  type DeployRun,
  type DeployRunState,
  type DeployRunSummary,
  type ReleaseGateResult,
  type SuiteError,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { ReleaseGates } from '#core/gates';
import type { Protection } from '#core/runtime/protection';
import type { CoreServices, OriginPort } from '#core/services';
import type { StoredDeployRun } from '#core/store/types';
import {
  abandoned,
  applyStageEvent,
  CANCEL_WAIT_MS,
  errorOf,
  isFinal,
  liveReleaseOf,
  lockState,
  notWaiting,
  SHA,
  sleep,
  stalePlan,
  TAIL_LINES,
  type ActiveLeg,
  type ActiveRun,
  type StageFollower,
} from './active';
import type { DeployBackend } from './backend';
import { createRunChannel, type ChannelTiming } from './channel';
import { activeLegs, createFleet, deploySteps, legFinal, newLegs, type FleetEnding } from './fleet';
import {
  gatedRung,
  gateLines,
  gateRequest,
  liveCommit,
  NO_COMMIT,
  timelineGates,
  unmetGates,
  wasLive,
} from './gates';
import {
  approvalSummary,
  commitsShown,
  finishPlan,
  pendingStep,
  planMigrations,
  recipeChanged,
  recipeText,
  rollbackSteps,
  scriptSteps,
  serverReaches,
} from './plan';
import { readRecipe, type ResolvedDeployRecipe } from './recipe';
import { recipeApproved, settingsUse, type RecipeUse } from './recipe-approval';
import { createRunRecords } from './records';
import { lockedError, refusal } from './refusals';
import { newMarker } from '#core/servers/remote';
import { deployRunDir } from './runner/layout';
import type {
  ServerDeployState,
  StageHandle,
  StageName,
  StageOutcome,
  StageScript,
  StageUpload,
} from './runner/types';
import { readLog } from './server';
import { tailUtf8 } from './text';
import { deployLink, type DeployRecorder } from './timeline';
import { rungInfo, usableTarget, type TargetDeps, type UsableTarget } from './targets';
import { localSource } from './upload';

// Deploys, rollbacks and their runs (deploy applet design §3.4–§3.8; DEPLOY-4 to DEPLOY-13). A run is one stage
// sequence on one Server, driven by WP 15.2's runner: deploy.start uploads and starts the prepare stage (changing
// nothing live) and answers once it runs; its end builds the plan, whose hash covers the stage that the one approval
// starts (activate, a rollback or a script), built before the approval. Every stage that runs recipe lines runs only
// once main approved the recipe (D3 as changed by the review of #147). The core follows each stage's events into the
// run's record, the windows and, at its end, the timeline and notifications. A dropped connection re-attaches at the
// byte offset with backoff; a run the core lost (a restart, a Server it can't reach) is `detached` until
// deploy.runs.get re-attaches. Logs carry deploy ids, step ids, states, exit codes and error codes, never output.
// Deploy Phase 2 plan §3.7: an environment with several Servers runs one leg per Server (fleet.ts), with the same
// plan, approval, records and end; a run on one Server keeps the path above.

export type DeployStartParams = { projectId: string; environmentKey: string; ref?: string };
/** Exactly one of a release, a deploy to undo (Roll back all), or a deploy to return to (§3.7). */
export type DeployRollbackParams = {
  projectId: string;
  environmentKey: string;
  releaseId?: string;
  undoDeployId?: string;
  toDeployId?: string;
};

export interface DeployRuns {
  start(params: DeployStartParams, origin: OriginPort, signal?: AbortSignal): Promise<{ deployId: string }>;
  rollback(
    params: DeployRollbackParams,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<{ deployId: string }>;
  /** `overrideReason`: why the deploy goes past an unmet `required` release gate (WP 15.8). */
  approve(
    params: { deployId: string; planHash: string; overrideReason?: string },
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
  /** The shared release-gate registry (WP 14.12): deploy asks it, never GitHub (WP 15.8). */
  gates: Pick<ReleaseGates, 'check'>;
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
  /** A run ended `succeeded`, stored as such (deploy Phase 4 plan §3.1.2: the smoke checks after a deploy). */
  succeeded?: (run: DeployRun, origin: OriginPort | null) => void;
}

const RECONNECT_MS = [1000, 2000, 4000, 8000, 16000, 30000];
/** ApprovalRequest's summary limit. */
const APPROVAL_SUMMARY_MAX = 4000;
const GRACE_MS = 2 * 60 * 1000;
export function createDeployRuns(deps: DeployRunsDeps): DeployRuns {
  const { services, backend } = deps;
  const { store, logger } = services;
  const now = deps.now ?? (() => new Date());
  const reconnectMs = deps.reconnectMs ?? RECONNECT_MS;
  const graceMs = deps.graceMs ?? GRACE_MS;
  const active = new Map<string, ActiveRun>();
  const records = createRunRecords({ store, logger });
  const { summaryOf, view } = records;
  const persist = (a: ActiveRun): void => records.save(a.run, a.recipe, a.gates);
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
    } & Pick<RecipeUse, 'processes' | 'smokeAfterDeploy'>,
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
      legs: activeLegs(run),
      recipe: target.recipe,
      processes: target.processes,
      smokeAfterDeploy: target.smokeAfterDeploy,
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
      upload: null,
      local: null,
      liveRelease: null,
      leavingMigrations: 0,
      auto: true,
      approving: false,
      stopping: false,
      abort: new AbortController(),
      recorded: false,
      gates: [],
      liveBefore: false,
      since: null,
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
    // Deploy Phase 2 plan §3.7: a run on one Server; one on several gets its legs as it starts.
    servers: [],
    serverCount: 1,
    partial: false,
    ...input,
  });

  // ── Sessions and stages ───────────────────────────────────────────────────────────────────────────────────────

  /** The session to the follower's Server: opened once, from the window that asks (none, once it closed). */
  const session = (
    on: StageFollower,
    origin: OriginPort | null,
    signal?: AbortSignal,
  ): Promise<SshSession> => {
    if (on.session) return on.session;
    if (origin === null)
      return Promise.reject(
        suiteError('CONNECTION_LOST', 'No window is open to reach the Server from', { retryable: true }),
      );
    const opened = backend.open(on.serverId, origin, signal).catch((error: unknown) => {
      on.session = null;
      throw error;
    });
    on.session = opened;
    return opened;
  };

  const closeSession = (on: StageFollower): void => {
    const opened = on.session;
    on.session = null;
    void opened?.then((s) => s.close()).catch(() => undefined);
  };

  /** Stops following the run: its own and every leg's timer, stage and session. */
  function stopFollowing(a: ActiveRun): void {
    for (const on of [a, ...a.legs]) {
      clearTimer(on);
      on.handle = null;
      closeSession(on);
    }
  }

  /**
   * What a stage script inserts (15.2's StageInput). The script strategy fetches nothing: its path stands in. On several
   * Servers, `leg` gives its release and commit, and whether that Server migrates. An upload's prepare is told of the
   * archive in its run folder (deploy Phase 2 plan PR 18).
   */
  function stageScript(
    a: ActiveRun,
    stage: StageName,
    migrationCount = 0,
    leg?: ActiveLeg,
    upload?: StageUpload,
  ): StageScript {
    const { run, recipe } = a;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the stage needs no local folder
    const { strategy, repository, uploadFrom, ...rest } = recipe;
    const { releaseId, sha } = leg?.record ?? run;
    const switching = stage === 'activate' || stage === 'preswitch' || stage === 'switch';
    return backend.script({
      stage,
      deployId: run.deployId,
      marker: newMarker(),
      path: run.path,
      strategy,
      recipe: { ...rest, repository: repository ?? run.path },
      environmentKey: run.environmentKey,
      branch: run.branch ?? a.environmentBranch,
      ref: stage === 'rollback' ? (releaseId ?? '') : (run.ref ?? a.environmentBranch),
      releaseId: switching || stage === 'rollback' ? releaseId : null,
      sha: switching ? sha : (upload?.commits.commit.sha ?? null),
      by: deps.by,
      startedAt: run.startedAt,
      migrationCount,
      ...(leg ? { migrate: leg.record.migrate } : {}),
      ...(upload ? { upload } : {}),
    });
  }

  /**
   * A prepare stage's script, on the Server `s` is a session to. For the upload source (deploy Phase 2 plan PR 18), only
   * once git's archive of the run's commit reached the run folder there, checked as it streamed: the script carries its
   * size, its SHA-256 and the commits since the live release, which every Server gets the same.
   */
  async function prepareScript(a: ActiveRun, s: SshSession, leg?: ActiveLeg): Promise<StageScript> {
    const { local } = a;
    if (local === null) return stageScript(a, 'prepare', 0, leg);
    local.commits ??= await local.source.commits(local.sha, a.liveRelease?.sha ?? null);
    const { commits } = local;
    const runDir = deployRunDir(a.run.path, 'releases', a.run.deployId);
    const sent = await local.source.send(local.sha, (archive) =>
      backend.runner.uploadArchive({ session: s, runDir, archive, signal: a.abort.signal }),
    );
    local.sent.set(leg?.record.serverId ?? a.serverId, sent);
    return stageScript(a, 'prepare', 0, leg, { ...sent, commits });
  }

  /** The run's Servers, the migrate one first. */
  const serverIdsOf = (a: ActiveRun): string[] =>
    a.legs.length > 0 ? a.legs.map((leg) => leg.serverId) : [a.serverId];

  /** The recipe this run resolved is still one main approved for its environment (the review of #151's gate). */
  const recipeStillApproved = (a: ActiveRun): boolean =>
    recipeApproved(store, {
      projectId: a.run.projectId,
      environmentKey: a.run.environmentKey,
      serverIds: serverIdsOf(a),
      path: a.run.path,
      recipe: a.recipe,
      processes: a.processes,
      smokeAfterDeploy: a.smokeAfterDeploy,
    });

  /**
   * Refuses when the run's Servers and path are no longer its environment's (relinked to another Server, a Server added
   * or gone, or the path changed since the run started): approving would deploy where the environment no longer points
   * (review of #154).
   */
  async function refuseMovedTarget(a: ActiveRun): Promise<void> {
    const target = await usableTarget(deps.targets, a.run.projectId, a.run.environmentKey, 'approved');
    const ids = target.servers.map((server) => server.id);
    if (ids.join('\u0000') !== serverIdsOf(a).join('\u0000') || target.settings.path !== a.run.path)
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

  /** The leg `on` is, when it is one of a run on several Servers. */
  const legOf = (a: ActiveRun, on: StageFollower): ActiveLeg | undefined =>
    on === a ? undefined : a.legs.find((leg) => leg === on);

  function armTimer(a: ActiveRun, on: StageFollower): void {
    if (on.timer) clearTimeout(on.timer);
    on.timer = setTimeout(
      () => {
        logger.warn('A deploy stage ran past its timeout', { deployId: a.run.deployId, stage: on.stage });
        const leg = legOf(a, on);
        const handle = on.handle;
        // A leg's end goes through the fleet, as its stage's own end would; the stage's late end is no longer read.
        if (leg) on.handle = null;
        void handle
          ?.cancel()
          .catch(() => undefined)
          .finally(() => {
            // Whether a switch leg went live: its switch step ended ok (review of #286).
            if (leg)
              void fleet.ended(a, leg, {
                result: 'timeout',
                failedStep: null,
                exitCode: null,
                revertedTo: null,
                live: leg.record.steps.some((step) => step.id === 'switch' && step.state === 'ok'),
              });
            else
              finish(a, 'failed', {
                error: suiteError('TIMEOUT', `The ${a.stage ?? 'deploy'} stage ran past its timeout`),
              });
          });
      },
      a.recipe.timeoutMinutes * 60 * 1000 + graceMs,
    );
    on.timer.unref?.();
  }

  const clearTimer = (on: StageFollower): void => {
    if (on.timer) clearTimeout(on.timer);
    on.timer = null;
  };

  /**
   * Follows a stage to its end, on the run's one Server or on one leg (`on`); a dropped connection re-attaches at the
   * byte offset (§3.7).
   */
  async function follow(a: ActiveRun, handle: StageHandle, on: StageFollower = a): Promise<void> {
    const leg = legOf(a, on);
    armTimer(a, on);
    try {
      for await (const event of handle.events) {
        if (a.closed || on.handle !== handle) return;
        if (event.type === 'stage') {
          clearTimer(on);
          on.handle = null;
          await (leg ? fleet.ended(a, leg, event.outcome) : stageEnded(a, event.outcome)).catch(
            (error: unknown) => finish(a, 'failed', { error: errorOf(error) }),
          );
          return;
        }
        applyStageEvent(a, event, persist, leg);
      }
      throw suiteError('CONNECTION_LOST', 'The deploy’s log ended without its outcome', { retryable: true });
    } catch (error) {
      clearTimer(on);
      if (a.closed || on.handle !== handle) return;
      on.handle = null;
      await reconnect(a, handle.offset(), error, on);
    }
  }

  async function reconnect(
    a: ActiveRun,
    offset: number,
    error: unknown,
    on: StageFollower = a,
  ): Promise<void> {
    const stage = on.stage;
    logger.info('Lost the connection to a deploy', {
      deployId: a.run.deployId,
      code: isSuiteError(error) ? error.code : undefined,
    });
    closeSession(on);
    for (const wait of reconnectMs) {
      await sleep(wait);
      if (a.closed || isFinal(a.run.state) || a.run.state === 'detached') return;
      const origin = a.origin;
      if (origin === null || stage === null) break;
      try {
        const handle = await backend.runner.attach({
          session: await session(on, origin),
          runDir: deployRunDir(a.run.path, a.run.strategy, a.run.deployId),
          stage,
          fromOffset: offset,
        });
        on.handle = handle;
        void follow(a, handle, on);
        return;
      } catch {
        closeSession(on);
      }
    }
    detach(a, error);
  }

  /** The core lost the run: deploy.runs.get re-attaches it (§3.7). */
  function detach(a: ActiveRun, error: unknown): void {
    if (a.run.state === 'detached' || isFinal(a.run.state)) return;
    a.run.state = 'detached';
    a.run.error = isSuiteError(error)
      ? errorOf(error)
      : { code: 'CONNECTION_LOST', message: 'Lost contact with the Server', retryable: true };
    persist(a);
    a.channel.changed();
    a.channel.flush();
    active.delete(a.run.deployId);
    stopFollowing(a);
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

  /** DEPLOY_LOCKED with the lock's owner, read from the server (§3.7): the run's one Server, or one leg's. */
  async function lockedNow(a: ActiveRun, leg?: ActiveLeg): Promise<SuiteError> {
    const label = leg?.label ?? a.label;
    if (a.origin !== null)
      try {
        const state = await backend.runner.read({
          session: await session(leg ?? a, a.origin),
          path: a.run.path,
          strategy: a.run.strategy,
        });
        if (state.lock) return errorOf(lockedError(state.lock, label));
        if (state.otherLock) return errorOf(lockedError(state.otherLock, label, 'other'));
      } catch {
        // The owner is unknown; the error still says the path is locked.
      }
    return {
      code: 'DEPLOY_LOCKED',
      message: `Another deploy holds the lock on ${label}`,
      retryable: false,
    };
  }

  const fleet = createFleet({
    backend,
    logger,
    persist,
    session: (leg, origin) => session(leg, origin),
    follow: (a, handle, leg) => void follow(a, handle, leg),
    stageScript: (a, stage, leg, migrationCount) => stageScript(a, stage, migrationCount, leg),
    prepareScript: async (a, leg, origin) => prepareScript(a, await session(leg, origin), leg),
    deliverPlan: (a, origin) => deliverPlan(a, origin),
    finish: (a, state, ending) => finish(a, state, ending),
    lockedNow,
    detach,
    recipeStillApproved: (a) => recipeStillApproved(a),
    refuseMovedTarget: (a) => refuseMovedTarget(a),
  });

  // ── Plans and approval ────────────────────────────────────────────────────────────────────────────────────────

  /** The stage the approval starts. */
  const nextStage = (a: ActiveRun): StageName =>
    a.run.kind === 'rollback' ? 'rollback' : a.recipe.strategy === 'script' ? 'script' : 'activate';

  /**
   * The release gates' results for the commit the run ships: none for a rollback to a release that was live before,
   * an unknown one when there is no commit to ask about. The registry never throws; a cancel stops it.
   */
  async function checkGates(a: ActiveRun, signal?: AbortSignal): Promise<ReleaseGateResult[]> {
    const request = gateRequest(a.run, a.liveBefore, a.since);
    if (request === null) return [];
    if (request === 'noCommit') return [NO_COMMIT];
    return deps.gates.check(request, signal ? AbortSignal.any([signal, a.abort.signal]) : a.abort.signal);
  }

  /**
   * The gates as they stand now (WP 15.8, review of #309). The plan shows them, with `gateNotMet` and the rung they
   * raise (never lower); its hash doesn't change. One that isn't met needs a reason: INVALID_INPUT without one.
   */
  async function gatesNow(
    a: ActiveRun,
    plan: DeployPlan,
    reason: string | null,
    signal?: AbortSignal,
  ): Promise<{ gates: ReleaseGateResult[]; unmet: boolean }> {
    const gates = await checkGates(a, signal);
    const unmet = unmetGates(gates).length > 0;
    plan.gates = gates;
    plan.warnings = [
      ...plan.warnings.filter((warning) => warning !== 'gateNotMet'),
      ...(unmet ? (['gateNotMet'] as const) : []),
    ];
    plan.rung = gatedRung(plan.rung, gates);
    if (unmet && reason === null)
      throw refusal(
        'INVALID_INPUT',
        'overrideReasonRequired',
        `A required release gate isn’t met for ${a.label}: give a reason to deploy anyway`,
      );
    return { gates, unmet };
  }

  /**
   * The run's plan as it stands now, with a new hash, and the stage script it binds; on several Servers, the stages it
   * starts on each (deploy Phase 2 plan §3.7).
   */
  async function buildPlan(a: ActiveRun): Promise<DeployPlan> {
    const { run, recipe } = a;
    const stage = nextStage(a);
    const migrations = planMigrations(recipe, run.kind, a.migrations);
    const migrationCount = migrations.status === 'pending' ? migrations.pending.length : 0;
    const legs = a.legs.length > 0 ? fleet.plan(a, migrationCount) : null;
    const script = legs === null ? stageScript(a, stage, migrationCount) : null;
    const rung = await rungInfo(deps.protection, run.projectId, run.environmentKey);
    // One check per run, for the one commit every Server deploys (WP 15.8); a cancel stops it.
    const gates = await checkGates(a);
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
          unmetGates(gates).length > 0 && 'gateNotMet',
        ],
        serverReaches: deploy ? serverReaches(recipe) : [],
        // A failed preview is approved at the typed rung at least; where the rung came from stays as it was. An unmet
        // required release gate raises it too, and is then its source (WP 15.8).
        rung: gatedRung(
          migrations.status === 'failed' ? { ...rung, rung: stricterRung(rung.rung, 'typed') } : rung,
          gates,
        ),
        recipeChanged: changes,
        // Deploy Phase 2 plan §5.3: each Server's release on several, the release gates' results (WP 15.8), and the
        // archive an upload sent (PR 18).
        servers: legs?.servers ?? [],
        gates,
        upload: deploy ? a.upload : null,
      },
      {
        serverId: a.serverId,
        path: run.path,
        recipe,
        script: script?.text ?? '',
        servers: legs?.binding ?? [],
        uploads: serverIdsOf(a).flatMap((serverId) => {
          const sent = a.local?.sent.get(serverId);
          return sent ? [{ serverId, ...sent }] : [];
        }),
      },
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
    // A cancel while the plan was being built (its release gates can take seconds, WP 15.8) discards the prepared run,
    // as a cancel of a waiting one does.
    if (a.abort.signal.aborted)
      return discard(a, a.origin).catch((error: unknown) =>
        logger.warn('Discarding a cancelled deploy failed', {
          deployId: a.run.deployId,
          code: isSuiteError(error) ? error.code : undefined,
        }),
      );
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
    overrideReason?: string,
  ): Promise<{ approvalId: string }> {
    const { run, next } = a;
    const plan = run.plan;
    const ready = a.legs.length > 0 ? a.legs.some((leg) => leg.next.length > 0) : next !== null;
    if (run.state !== 'awaitingApproval' || a.approving || plan === null || !ready)
      throw notWaiting(run.deployId);
    if (planHash !== plan.hash) throw stalePlan(a.label, 'mismatch');
    if (now().getTime() > Date.parse(plan.expiresAt)) throw stalePlan(a.label, 'expired');
    if (!recipeStillApproved(a))
      throw refusal('DEPLOY_TARGET_INVALID', 'recipeNotApproved', `The recipe for ${a.label} isn’t approved`);
    // The contract bounds the reason; a blank one is no reason (review of #309).
    const reason = overrideReason?.trim() || null;
    a.approving = true;
    let approvalId: string;
    try {
      await refuseMovedTarget(a);
      // The gates again, just before the decision (WP 15.8): one that isn't met now needs a reason, asked before any
      // prompt, and raises the rung; one met now never lowers what the plan showed.
      const { gates, unmet } = await gatesNow(a, plan, reason, signal);
      a.gates = timelineGates(gates, reason);
      const summary = [
        approvalSummary(plan, a.label),
        ...gateLines(gates),
        ...(unmet && reason !== null ? [`Override: ${reason}`] : []),
      ].join('\n');
      ({ approvalId } = await deps.protection.requireApproval(
        {
          applet: 'deploy',
          riskClass: 'deploy',
          target: a.label,
          context: { projectId: run.projectId, environmentKey: run.environmentKey },
          previewHash: plan.hash,
          summary: Array.from(summary).slice(0, APPROVAL_SUMMARY_MAX).join(''),
          link: deployLink(run, a.labels),
          atLeast: plan.rung.rung,
          ...(unmet ? { atLeastFrom: 'gate' as const } : {}),
        },
        origin,
        signal,
      ));
      // The run may have been discarded, or its environment relinked, while the prompt was open.
      if (run.state !== 'awaitingApproval') throw notWaiting(run.deployId);
      await refuseMovedTarget(a);
      // And the gates once more: a sign-off withdrawn while the prompt was open needs a reason (review of #309).
      a.gates = timelineGates((await gatesNow(a, plan, reason, signal)).gates, reason);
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
    deps.recorder.started(view(run), a.labels, a.gates);
    persist(a);
    a.channel.changed();
    try {
      if (next !== null) await launch(a, next, origin);
      else await fleet.launch(a, origin);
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
    extras: FleetEnding = {},
  ): void {
    const { run } = a;
    if (isFinal(run.state)) return;
    const failedStep = extras.failedStep ?? null;
    const { failedLeg } = extras;
    /** Steps that won't run now: the failed one, the others cancelled or skipped. */
    const settleSteps = (steps: DeployRun['steps'], failed: string | null, source?: string): void => {
      for (const step of steps) {
        if (step.state !== 'running' && step.state !== 'pending') continue;
        step.state =
          step.id === failed
            ? 'failed'
            : state === 'cancelled' || state === 'discarded'
              ? 'cancelled'
              : 'skipped';
        a.channel.step(step, source);
      }
    };
    if (a.legs.length === 0) settleSteps(run.steps, failedStep);
    for (const leg of a.legs) {
      // The migrate Server's steps are the run's own.
      settleSteps(
        leg.record.steps,
        leg === failedLeg ? failedStep : null,
        leg.record.migrate ? undefined : leg.serverId,
      );
      if (!legFinal(leg)) leg.record.state = 'cancelled';
    }
    run.state = state;
    run.finishedAt = now().toISOString();
    run.live = extras.live ?? run.live;
    run.partial = extras.partial ?? run.partial;
    run.failedStep = failedStep;
    run.revertedTo = extras.revertedTo ?? null;
    run.error = extras.error === undefined ? null : errorOf(extras.error);
    const tail = failedStep === null ? '' : ((failedLeg?.tails ?? a.tails).get(failedStep) ?? '');
    run.failedTail = tail === '' ? null : tailUtf8(tail, DEPLOY_FAILED_TAIL_MAX_BYTES, TAIL_LINES);
    records.keepPlan(run.deployId, run.plan);
    active.delete(run.deployId);
    persist(a);
    records.prune(run.projectId);
    if (a.recorded) deps.recorder.finished(view(run), a.labels, a.gates);
    if (state === 'succeeded') {
      deps.recorder.notify(view(run), a.labels, 'finished');
      deps.succeeded?.(view(run), a.origin);
    }
    if (state === 'failed') deps.recorder.notify(view(run), a.labels, 'failed');
    a.channel.changed();
    a.channel.flush();
    stopFollowing(a);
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
  async function discard(a: ActiveRun, origin: OriginPort | null): Promise<void> {
    if (a.legs.length > 0) return fleet.discard(a);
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
      const servers = run.servers.length > 0 ? run.servers.map((leg) => leg.serverId) : [run.serverId];
      if (servers.some((id) => id === null || !store.servers.get(id)))
        throw suiteError('NOT_FOUND', `A Server of deploy ${deployId} is gone`);
      const project = await deps.targets.projects.get(run.projectId);
      const environment = project.environments.find((e) => e.key === run.environmentKey) ?? {
        key: run.environmentKey,
        name: run.environmentKey,
        tag: 'production' as const,
      };
      const recipe = JSON.parse(row.recipe) as ResolvedDeployRecipe;
      // The run keeps no worker or cron lines, nor whether its checks run after it: the approval it needs covers the
      // environment's as they are now (Q9).
      const read = await readRecipe(store, project);
      const settings = read.state === 'ok' ? read.section.environments[run.environmentKey] : undefined;
      const names = run.servers.length > 0 ? run.servers.map((leg) => leg.serverName) : [run.serverName];
      const a = createActive(
        {
          project,
          environment,
          label: `${names.join(', ')}:${run.path}`,
          serverId: run.serverId ?? '',
          recipe,
          ...settingsUse(settings),
          environmentBranch: run.branch ?? run.ref ?? 'main',
        },
        { ...structuredClone(run), state: 'preparing', error: null, plan: null },
        origin,
      );
      a.auto = false;
      a.recorded = run.approvalId !== null;
      a.gates = row.gates ?? [];
      const [own] = a.legs;
      if (own) {
        // Several Servers (deploy Phase 2 plan §3.7): the run's own steps are the migrate Server's, as when it started.
        a.run.steps = own.record.steps;
        active.set(deployId, a);
        try {
          const { migrations } = row;
          await fleet.reattach(a, origin, migrations?.status === 'pending' ? migrations.pending.length : 0);
        } catch (error) {
          active.delete(deployId);
          stopFollowing(a);
          throw error;
        }
        persist(a);
        a.channel.changed();
        return a;
      }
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
      if (serverIdsOf(a).includes(serverId) && a.run.path === path && !isFinal(a.run.state))
        return { deployId: a.run.deployId, by: deps.by, state: lockState(a.run), since: a.run.startedAt };
    return null;
  }

  /**
   * Refuses a target this machine or the server says is locked; the server's state, read. The other strategy's lock
   * refuses even when abandoned, since only a deploy with that strategy discards it.
   */
  async function refuseLocked(
    target: UsableTarget,
    s: SshSession,
    label = target.label,
  ): Promise<ServerDeployState> {
    const state = await backend.runner.read({
      session: s,
      path: target.settings.path,
      strategy: target.recipe.strategy,
    });
    if (state.lock && !abandoned(state.lock, now().getTime())) throw lockedError(state.lock, label);
    if (state.otherLock) throw lockedError(state.otherLock, label, 'other');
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
      {
        ...target,
        serverId: target.server.id,
        ...settingsUse(target.settings),
        environmentBranch: target.branch,
      },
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

  /**
   * A run on several Servers (deploy Phase 2 plan §3.7): created as this machine's on every Server, each with its leg
   * and steps, the migrate Server's the run's own, and a session to each. A lock anywhere refuses it before any leg runs.
   */
  async function beginFleet(
    target: UsableTarget,
    run: DeployRun,
    steps: (migrate: boolean) => DeployRun['steps'],
    origin: OriginPort,
    signal: AbortSignal | undefined,
  ): Promise<ActiveRun> {
    for (const server of target.servers) {
      const local = localLock(server.id, target.settings.path);
      if (local) throw lockedError(local, `${server.name}:${target.settings.path}`);
    }
    const servers = newLegs(target, steps);
    Object.assign(run, { servers, serverCount: servers.length, steps: servers[0]?.steps ?? [] });
    const a = createActive(
      {
        ...target,
        serverId: target.server.id,
        ...settingsUse(target.settings),
        environmentBranch: target.branch,
      },
      run,
      origin,
    );
    active.set(run.deployId, a);
    try {
      await Promise.all(a.legs.map((leg) => session(leg, origin, signal)));
      return a;
    } catch (error) {
      abandon(a);
      throw error;
    }
  }

  /** A run that couldn't begin: forgotten, its sessions closed. */
  const abandon = (a: ActiveRun): void => {
    active.delete(a.run.deployId);
    stopFollowing(a);
    // A cancel that stopped the start (its upload) waits for the run to end: it has.
    a.settle();
  };

  /** The script strategy runs its steps in place on one Server: several would run them with no barrier at all. */
  function refuseScriptOnSeveral(target: UsableTarget): void {
    if (target.servers.length > 1 && target.recipe.strategy === 'script')
      throw suiteError(
        'UNSUPPORTED',
        `The script strategy deploys to one Server, and ${target.environment.name} has ${target.servers.length}`,
        { hint: 'Use the releases strategy, or link one Server to this environment.' },
      );
  }

  /** deploy.start on several Servers: prepare on every one, its plan once they all prepared (§3.7). */
  async function startFleet(
    target: UsableTarget,
    run: DeployRun,
    local: ActiveRun['local'],
    origin: OriginPort,
    signal: AbortSignal | undefined,
  ): Promise<{ deployId: string }> {
    const a = await beginFleet(target, run, (migrate) => deploySteps(target.recipe, migrate), origin, signal);
    a.local = local;
    try {
      const histories: DeployHistoryEntry[][] = [];
      for (const leg of a.legs) {
        const state = await refuseLocked(target, await session(leg, origin), leg.label);
        leg.liveRelease = liveReleaseOf(state);
        histories.push(state.history);
      }
      a.liveRelease = a.legs[0]?.liveRelease ?? null;
      a.since = liveCommit(histories);
      if (target.recipe.repository === null && a.local === null) {
        // Nothing the Servers could fetch from: the run fails at `fetch` without touching them.
        persist(a);
        finish(a, 'failed', {
          failedStep: 'fetch',
          failedLeg: a.legs[0],
          error: suiteError('TOOL_FAILED', 'No repository to fetch from'),
        });
        return { deployId: run.deployId };
      }
      await fleet.start(a, origin);
    } catch (error) {
      abandon(a);
      throw error;
    }
    persist(a);
    records.prune(run.projectId);
    a.channel.changed();
    for (const leg of a.legs) if (leg.handle) void follow(a, leg.handle, leg);
    return { deployId: run.deployId };
  }

  /**
   * The release each Server goes back to (§3.7): the one named, or each Server's from before (`undoDeployId`, Roll back
   * all) or of (`toDeployId`) one of this environment's deploys.
   */
  function rollbackReleases(target: UsableTarget, params: DeployRollbackParams): Map<string, string> {
    const { releaseId } = params;
    if (releaseId !== undefined) return new Map(target.servers.map((server) => [server.id, releaseId]));
    const undo = params.undoDeployId !== undefined;
    const deployId = params.undoDeployId ?? params.toDeployId ?? '';
    const from = active.get(deployId)?.run ?? stored(deployId)?.run;
    if (!from || from.projectId !== target.project.id || from.environmentKey !== target.environment.key)
      throw suiteError(
        'NOT_FOUND',
        `Deploy ${deployId} not found in ${target.project.name} · ${target.environment.name}`,
      );
    const legs = from.servers.length > 0 ? from.servers : [from];
    const wanted = new Map<string, string>();
    for (const server of target.servers) {
      const leg = legs.find((l) => l.serverId === server.id);
      const release = undo ? leg?.previousReleaseId : leg?.releaseId;
      if (!release)
        throw refusal(
          'NOT_FOUND',
          'releaseMissing',
          `${server.name}:${target.settings.path} keeps no release ${undo ? 'to go back to' : `from deploy ${deployId}`}`,
        );
      wanted.set(server.id, release);
    }
    return wanted;
  }

  /** deploy.rollback on several Servers: each back to its release, as one run with one approval (§3.7). */
  async function rollbackFleet(
    target: UsableTarget,
    wanted: ReadonlyMap<string, string>,
    origin: OriginPort,
    signal: AbortSignal | undefined,
  ): Promise<{ deployId: string }> {
    const to = wanted.get(target.server.id) ?? '';
    const run = newRun(target, {
      kind: 'rollback',
      ref: to,
      branch: null,
      sha: null,
      commitSubject: null,
      releaseId: to,
      previousReleaseId: null,
      steps: [],
    });
    const a = await beginFleet(
      target,
      run,
      () => rollbackSteps(target.recipe).map(pendingStep),
      origin,
      signal,
    );
    try {
      // Exempt from the gates only when every Server goes back to a release that was live there (review of #309).
      a.liveBefore = true;
      for (const leg of a.legs) {
        const { record } = leg;
        record.releaseId = wanted.get(leg.serverId) ?? null;
        const state = await refuseLocked(target, await session(leg, origin), leg.label);
        const release = state.releases.find((r) => r.releaseId === record.releaseId);
        if (!release)
          throw refusal(
            'NOT_FOUND',
            'releaseMissing',
            `${leg.label} keeps no release ${record.releaseId ?? ''}`,
          );
        Object.assign(record, {
          previousReleaseId: state.current,
          sha: release.sha !== null && SHA.test(release.sha) ? release.sha : null,
        });
        a.liveBefore &&= wasLive(state.history, release.releaseId);
        leg.liveRelease = liveReleaseOf(state);
        // A Server already on its release has nothing to roll back: one whose failed switch went back, say.
        const there = state.current === record.releaseId;
        if (there) {
          Object.assign(record, { state: 'succeeded', live: true });
          for (const step of record.steps) step.state = 'skipped';
        }
        if (record.migrate) {
          Object.assign(run, { branch: release.branch, sha: record.sha, previousReleaseId: state.current });
          a.liveRelease = leg.liveRelease;
          if (!there)
            a.leavingMigrations =
              state.releases.find((r) => r.releaseId === state.current)?.migrationsRan ?? 0;
        }
      }
      if (a.legs.every(legFinal))
        throw refusal('INVALID_INPUT', 'alreadyLive', `${to} is already live on every Server`);
    } catch (error) {
      abandon(a);
      throw error;
    }
    persist(a);
    records.prune(run.projectId);
    a.channel.changed();
    await deliverPlan(a, origin);
    return { deployId: run.deployId };
  }

  // ── Methods ───────────────────────────────────────────────────────────────────────────────────────────────────

  return {
    async start(params, origin, signal) {
      const target = await usableTarget(deps.targets, params.projectId, params.environmentKey, 'approved');
      refuseScriptOnSeveral(target);
      const { recipe } = target;
      const ref = params.ref ?? target.branch;
      const script = recipe.strategy === 'script';
      // The upload source resolves its commit on this machine before any Server is touched (deploy Phase 2 plan PR 18).
      let local: ActiveRun['local'] = null;
      if (!script && recipe.uploadFrom !== undefined) {
        const source = localSource(recipe.uploadFrom);
        local = { source, sha: await source.resolve(ref), commits: null, sent: new Map() };
      }
      const run = newRun(target, {
        kind: 'deploy',
        ref,
        branch: SHA.test(ref) ? null : ref,
        sha: null,
        commitSubject: null,
        releaseId: null,
        previousReleaseId: null,
        steps: script ? scriptSteps(recipe).map(pendingStep) : deploySteps(recipe, true),
      });
      if (target.servers.length > 1) return startFleet(target, run, local, origin, signal);
      const { a, s } = await begin(target, run, origin, signal);
      a.local = local;
      try {
        const state = await refuseLocked(target, s);
        a.liveRelease = liveReleaseOf(state);
        a.since = liveCommit([state.history]);
        if (!script && recipe.repository === null && a.local === null) {
          // Nothing the server could fetch from: the run fails at `fetch` without touching the server.
          persist(a);
          finish(a, 'failed', {
            failedStep: 'fetch',
            error: suiteError('TOOL_FAILED', 'No repository to fetch from'),
          });
          return { deployId: run.deployId };
        }
        if (!script) {
          const handle = await backend.runner.start({ session: s, script: await prepareScript(a, s) });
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
      if (target.recipe.strategy === 'script')
        throw refusal('INVALID_INPUT', 'noReleases', 'The script strategy keeps no releases to roll back to');
      const wanted = rollbackReleases(target, params);
      if (target.servers.length > 1) return rollbackFleet(target, wanted, origin, signal);
      const releaseId = wanted.get(target.server.id) ?? '';
      const run = newRun(target, {
        kind: 'rollback',
        ref: releaseId,
        branch: null,
        sha: null,
        commitSubject: null,
        releaseId,
        previousReleaseId: null,
        steps: rollbackSteps(target.recipe).map(pendingStep),
      });
      const { a, s } = await begin(target, run, origin, signal);
      try {
        const state = await refuseLocked(target, s);
        const release = state.releases.find((r) => r.releaseId === releaseId);
        if (!release)
          throw refusal('NOT_FOUND', 'releaseMissing', `${target.label} keeps no release ${releaseId}`);
        if (state.current === releaseId)
          throw refusal('INVALID_INPUT', 'alreadyLive', `${releaseId} is already live`);
        Object.assign(run, {
          branch: release.branch,
          sha: release.sha !== null && SHA.test(release.sha) ? release.sha : null,
          previousReleaseId: state.current,
        });
        a.liveBefore = wasLive(state.history, releaseId);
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

    async approve({ deployId, planHash, overrideReason }, origin, signal) {
      const a = await activeRun(deployId, origin, () => notWaiting(deployId));
      return approveActive(a, planHash, origin, signal, overrideReason);
    },

    async refreshPlan(deployId, origin) {
      const a = await activeRun(deployId, origin, () => notWaiting(deployId));
      const { run } = a;
      if (run.state !== 'awaitingApproval' || a.approving) throw notWaiting(deployId);
      if (a.legs.length > 0) {
        // Every Server's prepared release must still be there, under this run's lock.
        if (!(await fleet.refresh(a, origin))) {
          await fleet.discard(a);
          throw notWaiting(deployId);
        }
      } else {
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
            throw refusal(
              'NOT_FOUND',
              'releaseMissing',
              `${a.label} keeps no release ${run.releaseId ?? ''}`,
            );
          run.previousReleaseId = state.current;
          a.liveRelease = liveReleaseOf(state);
          a.leavingMigrations = state.releases.find((r) => r.releaseId === state.current)?.migrationsRan ?? 0;
        }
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
      a.abort.abort();
      if (a.legs.length > 0) return fleet.cancel(a);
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
      if (!a || a.run.state !== 'awaitingApproval') return;
      // On several Servers, the others' prepared releases and locks go too.
      if (a.legs.length > 0) void fleet.discard(a).catch(() => finish(a, 'discarded'));
      else finish(a, 'discarded');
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
        a.channel.flush();
        stopFollowing(a);
        a.settle();
      }
      active.clear();
    },
  };
}
