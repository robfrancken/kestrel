import {
  isSuiteError,
  suiteError,
  type DeployPlanServer,
  type DeployRun,
  type DeployRunServer,
  type DeployRunServerState,
  type DeployStep,
  type SuiteError,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { Logger, OriginPort } from '#core/services';
import { CANCEL_WAIT_MS, isFinal, liveReleaseOf, sleep, type ActiveLeg, type ActiveRun } from './active';
import type { DeployBackend } from './backend';
import { activateSteps, pendingStep, prepareSteps, type PlanBinding } from './plan';
import type { ResolvedDeployRecipe } from './recipe';
import { refusal } from './refusals';
import { deployRunDir } from './runner/layout';
import type { StageHandle, StageName, StageOutcome, StageScript } from './runner/types';
import type { UsableTarget } from './targets';

// The coordinated switch (deploy Phase 2 plan §3.7, WP 15.9c): a run on several Servers drives one leg per Server with
// WP 15.2's runner. It prepares on every Server in parallel and plans once they all prepared the same commit; after the
// one approval it runs preswitch (migrate on the migrate Server, then the before-switch lines) on every Server, and
// uploads every switch script meanwhile. The barrier starts every switch together, once every preswitch ended ok. A
// failure before the barrier stops the other legs and cleans up every Server, so nothing live changed; a switch that
// fails after it leaves the others live (`partial`), for Roll back all. A rollback runs the rollback stage on every
// Server that isn't on its release yet. The run engine (runs.ts) lends its primitives: sessions, following a stage,
// the records, the plan and the run's end.

/** How a run ends, with what runs.ts's `finish` records. */
export interface FleetEnding {
  failedStep?: string | null;
  revertedTo?: string | null;
  live?: boolean;
  partial?: boolean;
  /** The leg whose step failed, for the failed step's state and tail. */
  failedLeg?: ActiveLeg;
  error?: unknown;
}

export interface FleetDeps {
  backend: DeployBackend;
  logger: Logger;
  persist(a: ActiveRun): void;
  session(leg: ActiveLeg, origin: OriginPort | null): Promise<SshSession>;
  follow(a: ActiveRun, handle: StageHandle, leg: ActiveLeg): void;
  stageScript(a: ActiveRun, stage: StageName, leg: ActiveLeg, migrationCount?: number): StageScript;
  /** A leg's prepare script, once an upload's archive reached that Server (deploy Phase 2 plan PR 18). */
  prepareScript(a: ActiveRun, leg: ActiveLeg, origin: OriginPort): Promise<StageScript>;
  deliverPlan(a: ActiveRun, origin: OriginPort | null): Promise<void>;
  finish(a: ActiveRun, state: 'succeeded' | 'failed' | 'cancelled' | 'discarded', ending?: FleetEnding): void;
  lockedNow(a: ActiveRun, leg: ActiveLeg): Promise<SuiteError>;
  detach(a: ActiveRun, error: unknown): void;
  recipeStillApproved(a: ActiveRun): boolean;
  /** Refuses when the run's Servers or path are no longer its environment's. */
  refuseMovedTarget(a: ActiveRun): Promise<void>;
}

export interface Fleet {
  /** Starts every leg's prepare; refuses, with every started one stopped and cleaned up, when one doesn't start. */
  start(a: ActiveRun, origin: OriginPort): Promise<void>;
  /** Builds the stages the approval starts on each Server, and what the plan shows and binds of them. */
  plan(
    a: ActiveRun,
    migrationCount: number,
  ): { servers: DeployPlanServer[]; binding: PlanBinding['servers'] };
  /** After the approval: every preswitch, or every rollback. */
  launch(a: ActiveRun, origin: OriginPort): Promise<void>;
  /** A leg's stage ended. */
  ended(a: ActiveRun, leg: ActiveLeg, outcome: StageOutcome): Promise<void>;
  cancel(a: ActiveRun): Promise<void>;
  discard(a: ActiveRun): Promise<void>;
  /** Re-reads every Server for a refreshed plan: false when a prepared release or its lock is gone. */
  refresh(a: ActiveRun, origin: OriginPort): Promise<boolean>;
  /** Follows a detached run again; only an approved run goes on (review of #263). */
  reattach(a: ActiveRun, origin: OriginPort, migrationCount: number): Promise<void>;
}

const LEG_FINAL: readonly DeployRunServerState[] = ['succeeded', 'failed', 'cancelled', 'reverted'];
const BEFORE_SWITCH: readonly DeployRunServerState[] = [
  'pending',
  'preparing',
  'prepared',
  'preswitch',
  'waiting',
];

export const legFinal = (leg: Pick<ActiveLeg, 'record'>): boolean => LEG_FINAL.includes(leg.record.state);

/** A deploy's steps on one Server: only the migrate Server previews and runs migrations. */
export function deploySteps(recipe: ResolvedDeployRecipe, migrate: boolean): DeployStep[] {
  const runs = migrate ? recipe : { ...recipe, migrate: null };
  return [...prepareSteps(runs), ...activateSteps(runs)].map(pendingStep);
}

/** Each Server's leg as the run begins, the migrate one first, with its steps. */
export function newLegs(target: UsableTarget, steps: (migrate: boolean) => DeployStep[]): DeployRunServer[] {
  return target.servers.map((server, n) => ({
    serverId: server.id,
    serverName: server.name,
    migrate: n === 0,
    state: 'pending',
    releaseId: null,
    previousReleaseId: null,
    sha: null,
    failedStep: null,
    revertedTo: null,
    live: false,
    steps: steps(n === 0),
  }));
}

/** What follows each of the run's `servers`, whose records they are. */
export function activeLegs(run: DeployRun): ActiveLeg[] {
  return run.servers.map((record) => ({
    record,
    serverId: record.serverId ?? '',
    label: `${record.serverName}:${run.path}`,
    session: null,
    handle: null,
    stage: null,
    timer: null,
    tails: new Map(),
    next: [],
    uploaded: null,
    liveRelease: null,
    error: null,
  }));
}

const rejected = (result: PromiseSettledResult<unknown>): result is PromiseRejectedResult =>
  result.status === 'rejected';

/** A switch's or a rollback's end, as its leg's state. */
function switchedState(outcome: StageOutcome): DeployRunServerState {
  if (outcome.result === 'ok') return 'succeeded';
  if (outcome.revertedTo !== null) return 'reverted';
  return outcome.result === 'cancelled' ? 'cancelled' : 'failed';
}

export function createFleet(deps: FleetDeps): Fleet {
  const { backend, logger } = deps;

  /** Why a leg's stage failed, naming its Server. */
  function legError(a: ActiveRun, leg: ActiveLeg, outcome: StageOutcome): SuiteError {
    const where = leg.record.serverName;
    if (outcome.result === 'timeout')
      return suiteError(
        'TIMEOUT',
        `The ${leg.stage ?? 'deploy'} stage ran past ${a.recipe.timeoutMinutes} minutes on ${where}`,
      );
    if (outcome.revertedTo !== null)
      return suiteError(
        'TOOL_FAILED',
        `${outcome.failedStep ?? 'health'} failed on ${where}, which went back to ${outcome.revertedTo}`,
      );
    return suiteError(
      'TOOL_FAILED',
      `${outcome.failedStep ?? leg.stage ?? 'The deploy'} exited with code ${outcome.exitCode ?? 'unknown'} on ${where}`,
    );
  }

  async function startLeg(
    a: ActiveRun,
    leg: ActiveLeg,
    script: StageScript,
    origin: OriginPort | null,
    options: { follow?: boolean; uploaded?: boolean } = {},
  ): Promise<void> {
    const handle = await backend.runner.start({
      session: await deps.session(leg, origin),
      script,
      uploaded: options.uploaded ?? false,
    });
    leg.handle = handle;
    leg.stage = script.stage;
    if (a.stopping) void handle.cancel().catch(() => undefined);
    if (options.follow ?? true) deps.follow(a, handle, leg);
  }

  /**
   * Follows a leg's stage again from byte 0 (its step events are idempotent). One that never started on its Server
   * starts now when `start` is given, which only an approved run's stages are; else the re-attach fails.
   */
  async function resume(
    a: ActiveRun,
    leg: ActiveLeg,
    stage: StageName,
    origin: OriginPort,
    start: StageScript | null,
  ): Promise<void> {
    let handle: StageHandle;
    try {
      handle = await backend.runner.attach({
        session: await deps.session(leg, origin),
        runDir: deployRunDir(a.run.path, a.run.strategy, a.run.deployId),
        stage,
        fromOffset: 0,
      });
    } catch (error) {
      if (start === null || !isSuiteError(error) || error.code !== 'NOT_FOUND') throw error;
      if (await mayLaunch(a)) await startLeg(a, leg, start, origin);
      return;
    }
    leg.handle = handle;
    leg.stage = stage;
    deps.follow(a, handle, leg);
  }

  /**
   * Stops every leg's stage and, for a deploy, removes what each Server prepared before its switch (`failed`, the leg
   * whose stage failed there, too): its unfinished release and its lock. Nothing that went live is touched.
   */
  async function stop(a: ActiveRun, failed?: ActiveLeg): Promise<void> {
    a.stopping = true;
    await Promise.all(
      a.legs.flatMap((leg) => (leg.handle ? [leg.handle.cancel().catch(() => undefined)] : [])),
    );
    if (a.run.kind !== 'deploy') return;
    await Promise.all(
      a.legs
        .filter((leg) => leg === failed || BEFORE_SWITCH.includes(leg.record.state))
        .map(async (leg) => {
          try {
            await backend.runner.cleanup({
              session: await deps.session(leg, a.origin),
              path: a.run.path,
              strategy: a.run.strategy,
              deployId: a.run.deployId,
              releaseId: leg.record.releaseId,
            });
          } catch (error) {
            logger.warn('A deploy could not clean up one of its Servers', {
              deployId: a.run.deployId,
              code: isSuiteError(error) ? error.code : undefined,
            });
          }
        }),
    );
  }

  /**
   * Ends the run before any Server switched: every leg stops, every Server is cleaned up, and nothing live changed. When
   * the migrate Server's `migrate` step started, what it changed in the database stays: the plan says so.
   */
  async function endBeforeSwitch(
    a: ActiveRun,
    state: 'failed' | 'cancelled',
    ending: FleetEnding = {},
  ): Promise<void> {
    await stop(a, ending.failedLeg);
    const plan = a.run.plan;
    const migrated = a.legs[0]?.record.steps.some((step) => step.id === 'migrate' && step.startedAt !== null);
    if (migrated && plan !== null && !plan.warnings.includes('migrationsNotUndone'))
      plan.warnings.push('migrationsNotUndone');
    deps.finish(a, state, { ...ending, live: false });
  }

  /** How the switches left the Servers: the migrate one's `live`, and `partial` when some went live and not all. */
  const switchedEnding = (a: ActiveRun): Pick<FleetEnding, 'live' | 'partial'> => ({
    live: a.legs[0]?.record.live ?? false,
    partial:
      a.legs.some((leg) => leg.record.live) && !a.legs.every((leg) => leg.record.state === 'succeeded'),
  });

  /**
   * Ends the run once a switch or a rollback started on some Server: every leg is stopped and answers with how it
   * ended (up to CANCEL_WAIT_MS), so `live` and `partial` say what the Servers run now (review of #286).
   */
  async function endAfterSwitch(a: ActiveRun, state: 'failed' | 'cancelled', error?: unknown): Promise<void> {
    await stop(a);
    for (let waited = 0; waited < CANCEL_WAIT_MS; waited += 50) {
      if (!a.legs.some((leg) => leg.record.state === 'switching')) break;
      await sleep(50);
    }
    deps.finish(a, state, { ...switchedEnding(a), ...(error === undefined ? {} : { error }) });
  }

  /**
   * Whether the run may still start a stage that runs recipe lines: its recipe still approved, and its Servers and path
   * still its environment's. Else the run ends, before any Server switched.
   */
  async function mayLaunch(a: ActiveRun): Promise<boolean> {
    let error: unknown = null;
    if (!deps.recipeStillApproved(a))
      error = refusal(
        'DEPLOY_TARGET_INVALID',
        'recipeNotApproved',
        `The recipe for ${a.label} isn’t approved`,
      );
    else
      try {
        await deps.refuseMovedTarget(a);
      } catch (moved) {
        error = moved;
      }
    if (error === null) return true;
    await endBeforeSwitch(a, 'failed', { error });
    return false;
  }

  /** A leg failed before the switch: the run ends with nothing live changed, its Server cleaned up too. */
  async function failBeforeSwitch(a: ActiveRun, leg: ActiveLeg, outcome: StageOutcome): Promise<void> {
    const error = outcome.result === 'locked' ? await deps.lockedNow(a, leg) : legError(a, leg, outcome);
    leg.record.state = outcome.result === 'cancelled' ? 'cancelled' : 'failed';
    await endBeforeSwitch(a, 'failed', { failedLeg: leg, failedStep: outcome.failedStep, error });
  }

  /**
   * The first leg whose Server no longer holds this run's lock waiting at the barrier: a teammate may have broken it
   * while the run was away, which removed that Server's release (review of #286).
   */
  async function lostLock(a: ActiveRun): Promise<ActiveLeg | null> {
    const held = await Promise.all(
      a.legs.map(async (leg) => {
        try {
          const { lock } = await backend.runner.read({
            session: await deps.session(leg, a.origin),
            path: a.run.path,
            strategy: a.run.strategy,
          });
          return lock?.deployId === a.run.deployId && lock.waiting === true;
        } catch {
          return false;
        }
      }),
    );
    return a.legs.find((_, n) => !held[n]) ?? null;
  }

  const switchScript = (leg: ActiveLeg): StageScript => {
    const script = leg.next.find((s) => s.stage === 'switch');
    if (script === undefined) throw suiteError('INTERNAL', `No switch stage for ${leg.label}`);
    return script;
  };

  /** Whether the leg's switch script is on its Server: the upload during its preswitch, else once more now. */
  async function uploaded(a: ActiveRun, leg: ActiveLeg): Promise<boolean> {
    if (leg.uploaded !== null && (await leg.uploaded)) return true;
    try {
      await backend.runner.upload({ session: await deps.session(leg, a.origin), script: switchScript(leg) });
      return true;
    } catch {
      return false;
    }
  }

  /** Every leg prepared: one plan, once every Server prepared the same commit (a push during prepare fails, Q4). */
  async function prepared(a: ActiveRun): Promise<void> {
    const shas = a.legs.map((leg) => leg.record.sha);
    if (shas.some((sha) => sha === null) || new Set(shas).size > 1) {
      const which = a.legs
        .map((leg) => `${leg.record.serverName} prepared ${leg.record.sha?.slice(0, 7) ?? 'no commit'}`)
        .join(', ');
      return endBeforeSwitch(a, 'failed', {
        error: suiteError('TOOL_FAILED', `${which}: the branch moved while they prepared`, {
          hint: 'Deploy again.',
        }),
      });
    }
    await deps.deliverPlan(a, a.auto ? a.origin : null);
  }

  /**
   * Every preswitch ended ok: every switch starts together, each launch sent at once and none before (§3.7). Before any
   * launch (review of #286): the run may still launch, every Server still holds its lock waiting at the barrier, and
   * every switch script is on its Server; else no Server switches. The legs are recorded as switching before any
   * launch, so a re-attach follows a switch that started and never starts one twice (review of #279). A launch that
   * fails detaches the run, and the re-attach sorts out which switch started.
   */
  async function barrier(a: ActiveRun): Promise<void> {
    if (a.stopping || isFinal(a.run.state)) return;
    if (!(await mayLaunch(a))) return;
    const lost = await lostLock(a);
    if (lost !== null)
      return endBeforeSwitch(a, 'failed', {
        error: suiteError(
          'TOOL_FAILED',
          `${lost.label} no longer holds this deploy’s lock, so no Server switched`,
          {
            hint: 'Deploy again.',
          },
        ),
      });
    const ready = await Promise.all(a.legs.map((leg) => uploaded(a, leg)));
    if (ready.includes(false))
      return endBeforeSwitch(a, 'failed', {
        error: suiteError(
          'TOOL_FAILED',
          'The switch stage couldn’t be written on every Server, so no Server switched',
        ),
      });
    if (a.stopping || isFinal(a.run.state)) return;
    for (const leg of a.legs) leg.record.state = 'switching';
    deps.persist(a);
    a.channel.changed();
    const launched = await Promise.allSettled(
      a.legs.map((leg) => startLeg(a, leg, switchScript(leg), a.origin, { uploaded: true })),
    );
    const failed = launched.find(rejected);
    if (failed) deps.detach(a, failed.reason);
  }

  /** Every leg's switch or rollback ended: the run's end. One that failed leaves the others live (`partial`). */
  function settle(a: ActiveRun): void {
    const own = a.legs[0]?.record;
    const failedLeg = a.legs.find((leg) => leg.record.state !== 'succeeded');
    if (failedLeg === undefined) return deps.finish(a, 'succeeded', { live: own?.live ?? false });
    deps.finish(a, 'failed', {
      ...switchedEnding(a),
      failedLeg,
      failedStep: failedLeg.record.failedStep,
      revertedTo: own?.revertedTo ?? null,
      error:
        failedLeg.error ?? suiteError('TOOL_FAILED', `The deploy failed on ${failedLeg.record.serverName}`),
    });
  }

  /** The stages the approval starts on a Server: preswitch and switch, or a rollback where one is needed. */
  const scriptsFor = (a: ActiveRun, leg: ActiveLeg, migrationCount: number): StageScript[] =>
    a.run.kind === 'rollback'
      ? legFinal(leg)
        ? []
        : [deps.stageScript(a, 'rollback', leg)]
      : [deps.stageScript(a, 'preswitch', leg), deps.stageScript(a, 'switch', leg, migrationCount)];

  return {
    async start(a, origin) {
      for (const leg of a.legs) leg.record.state = 'preparing';
      const started = await Promise.allSettled(
        a.legs.map(async (leg) =>
          startLeg(a, leg, await deps.prepareScript(a, leg, origin), origin, { follow: false }),
        ),
      );
      const failed = started.find(rejected);
      if (failed) {
        await stop(a);
        throw failed.reason;
      }
    },

    plan(a, migrationCount) {
      for (const leg of a.legs) leg.next = scriptsFor(a, leg, migrationCount);
      return {
        servers: a.legs.map(({ serverId, record, liveRelease }) => ({
          serverId,
          serverName: record.serverName,
          releaseId: record.releaseId,
          previous:
            record.previousReleaseId === null
              ? null
              : {
                  releaseId: record.previousReleaseId,
                  sha: liveRelease?.releaseId === record.previousReleaseId ? liveRelease.sha : null,
                },
          migrate: record.migrate,
        })),
        binding: a.legs.map((leg) => ({
          serverId: leg.serverId,
          path: a.run.path,
          releaseId: leg.record.releaseId,
          scripts: leg.next.map((script) => script.text),
        })),
      };
    },

    async launch(a, origin) {
      const rollback = a.run.kind === 'rollback';
      const legs = a.legs.filter((leg) => leg.next.length > 0);
      for (const leg of legs) leg.record.state = rollback ? 'switching' : 'preswitch';
      deps.persist(a);
      a.channel.changed();
      const started = await Promise.allSettled(legs.map((leg) => startLeg(a, leg, leg.next[0]!, origin)));
      const failed = started.find(rejected);
      if (failed) {
        // A rollback may have switched some Servers meanwhile; a preswitch switched none.
        if (rollback) await endAfterSwitch(a, 'failed', failed.reason);
        else await endBeforeSwitch(a, 'failed', { error: failed.reason });
        throw failed.reason;
      }
      if (rollback) return;
      // The switch scripts go up while the preswitches run, so the barrier only launches them.
      for (const leg of legs) {
        const script = leg.next[1];
        if (script === undefined) continue;
        leg.uploaded = deps
          .session(leg, origin)
          .then((session) => backend.runner.upload({ session, script }))
          .then(
            () => true,
            () => false,
          );
      }
    },

    async ended(a, leg, outcome) {
      const { record } = leg;
      const stage = leg.stage;
      Object.assign(record, {
        failedStep: outcome.failedStep,
        revertedTo: outcome.revertedTo,
        live: outcome.live,
      });
      const switched = stage === 'switch' || stage === 'rollback';
      if (switched) {
        record.state = switchedState(outcome);
        if (record.state !== 'succeeded') leg.error = legError(a, leg, outcome);
      }
      deps.persist(a);
      // A run being stopped or ended: whoever stops it cleans up and records its end.
      if (a.stopping || isFinal(a.run.state)) return;
      a.channel.changed();
      if (switched) {
        if (a.legs.every(legFinal)) settle(a);
        return;
      }
      if (outcome.result !== 'ok') return failBeforeSwitch(a, leg, outcome);
      record.state = stage === 'prepare' ? 'prepared' : 'waiting';
      deps.persist(a);
      // Once per run: the plan only while preparing, the barrier only once every preswitch ended.
      if (
        stage === 'prepare' &&
        a.run.state === 'preparing' &&
        a.legs.every((l) => l.record.state === 'prepared')
      )
        return prepared(a);
      if (stage === 'preswitch' && a.legs.every((l) => l.record.state === 'waiting')) return barrier(a);
    },

    async cancel(a) {
      if (a.legs.some((leg) => leg.record.state === 'switching')) return endAfterSwitch(a, 'cancelled');
      await endBeforeSwitch(a, 'cancelled');
    },

    async discard(a) {
      await stop(a);
      deps.finish(a, 'discarded');
    },

    async refresh(a, origin) {
      for (const leg of a.legs) {
        const state = await backend.runner.read({
          session: await deps.session(leg, origin),
          path: a.run.path,
          strategy: a.run.strategy,
        });
        if (a.run.kind === 'deploy') {
          // Each prepared release must still be there, under this run's lock.
          if (
            state.lock?.deployId !== a.run.deployId ||
            !state.releases.some((r) => r.releaseId === leg.record.releaseId)
          )
            return false;
          continue;
        }
        if (legFinal(leg)) continue;
        if (!state.releases.some((r) => r.releaseId === leg.record.releaseId))
          throw refusal(
            'NOT_FOUND',
            'releaseMissing',
            `${leg.label} keeps no release ${leg.record.releaseId ?? ''}`,
          );
        leg.record.previousReleaseId = state.current;
        leg.liveRelease = liveReleaseOf(state);
        if (leg.record.migrate) {
          a.run.previousReleaseId = state.current;
          a.liveRelease = leg.liveRelease;
          a.leavingMigrations = state.releases.find((r) => r.releaseId === state.current)?.migrationsRan ?? 0;
        }
      }
      return true;
    },

    async reattach(a, origin, migrationCount) {
      if (a.run.approvalId === null) {
        // Review of #263: a re-attach never starts a run nobody approved. Each prepare is read again from byte 0, since
        // its events rebuild the plan's facts, and the plan waits for an approval (`auto` is off after a re-attach).
        a.run.state = 'preparing';
        if (a.run.kind === 'rollback') return deps.deliverPlan(a, null);
        // Every leg prepares again as it is read, so the plan is built once, after the last (review of #286).
        for (const leg of a.legs) leg.record.state = 'preparing';
        await Promise.all(a.legs.map((leg) => resume(a, leg, 'prepare', origin, null)));
        return;
      }
      // Approved: the run goes on. A run detached at the barrier switches; a stage that started is followed again.
      a.run.state = 'running';
      for (const leg of a.legs) leg.next = scriptsFor(a, leg, migrationCount);
      await Promise.all(
        a.legs.map(async (leg) => {
          const { state } = leg.record;
          if (a.run.kind === 'rollback') {
            if (!legFinal(leg)) await resume(a, leg, 'rollback', origin, leg.next[0] ?? null);
          } else if (state === 'prepared' || state === 'preswitch') {
            leg.record.state = 'preswitch';
            await resume(a, leg, 'preswitch', origin, leg.next[0] ?? null);
          } else if (state === 'switching') await resume(a, leg, 'switch', origin, leg.next[1] ?? null);
        }),
      );
      if (a.run.kind === 'deploy' && a.legs.every((leg) => leg.record.state === 'waiting')) await barrier(a);
    },
  };
}
