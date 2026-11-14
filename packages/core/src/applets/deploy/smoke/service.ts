import { randomUUID } from 'node:crypto';

import { brand } from '@suite/brand';
import {
  DEPLOY_FINAL_STATES,
  formatDeepLink,
  isSuiteError,
  SMOKE_RUNS_KEPT,
  suiteError,
  type DeployRun,
  type DeploySmokeCheck,
  type SmokeCheckResult,
  type SmokeRun,
  type SmokeRunSummary,
  type SmokeTimelineData,
  type SmokeTrigger,
} from '@suite/contracts';

import type { NotificationsService } from '#core/notifications/service';
import type { CoreServices, OriginPort } from '#core/services';
import { smokeRunners } from '#core/smoke';
import type { StoredDeployRun } from '#core/store/types';
import type { TimelineService } from '#core/timeline/service';
import { summaryLine } from '#core/timeline/text';
import type { DeployBackend } from '../backend';
import { refusal } from '../refusals';
import { withSession } from '#core/servers/remote';
import { usableTarget, type TargetDeps, type UsableTarget } from '../targets';
import { runChecks, SMOKE_TIMING, type SmokeTiming } from './checks';
import { blankResult, codeCheckResult, runState } from './evaluate';
import { runSqlCheck } from './sql';

// Deploy Phase 4 plan §3.1.2 (DEPLOY-38, workflow 10): a deploy's smoke runs. A run is for the environment's current
// release only (`notCurrent`: by this machine's records, the environment's newest run that left its release live must be
// this one, and must have succeeded), and only once main approved the checks with the recipe (they are in its hash). The
// checks run one at a time (checks.ts): SQL on the environment's linked database (sql.ts), code through the smoke seam
// on the deploy's Server, in its current release, at code's readOnly level. A run lives in memory while it runs and is
// stored when it ends, with the environment's newest SMOKE_RUNS_KEPT kept; a timeline entry and, when a check failed or
// errored, a notification with counts and names follow. Nothing rolls back: the run view offers that. With the
// environment's `smokeAfterDeploy`, a deploy that succeeded starts a run by itself, which closes the database
// connection it opened, since no one asked for it (review of #404). One deploy has one run at a time. Before each code
// check, the Server's own `current` must still point at the deploy's release, or the check errors `notCurrent`:
// another machine may have deployed since this one's records, or during the run (review of #404, #415).

export interface DeploySmoke {
  /** Starts a run of the recipe's checks; the run in progress for this deploy when there is one. */
  run(deployId: string, origin: OriginPort | null, trigger?: SmokeTrigger): Promise<{ smokeRunId: string }>;
  get(smokeRunId: string): SmokeRun;
  list(projectId: string, environmentKey: string): Promise<{ runs: SmokeRunSummary[] }>;
  /** A deploy succeeded: runs its checks when its environment asks (`smokeAfterDeploy`). Never throws. */
  afterDeploy(run: DeployRecord, origin: OriginPort | null): void;
  /** The core is closing: stops every run. */
  closeAll(): void;
}

/** A deploy run as the store keeps it. */
type DeployRecord = StoredDeployRun['run'];

export interface SmokeDeps {
  services: CoreServices;
  targets: TargetDeps;
  /** Reads the release the Server's `current` points to. */
  backend: Pick<DeployBackend, 'open' | 'runner'>;
  timeline: Pick<TimelineService, 'append'>;
  notifications: Pick<NotificationsService, 'post'>;
  timing?: SmokeTiming;
}

/** How long a code check may run, in whole seconds: the check's time. */
const codeSeconds = (timing: SmokeTiming): number => Math.max(1, Math.floor(timing.checkMs / 1000));

/** The folder a release runs from on the Server: `<path>/current`, or the path itself for the script strategy. */
const currentFolder = (run: Pick<DeployRun, 'path' | 'strategy'>): string =>
  run.strategy === 'releases' ? `${run.path}/current` : run.path;

/** How many runs back `notCurrent` looks for the run whose release is live. */
const CURRENT_LOOKBACK = 50;

/**
 * Why `run` isn't the environment's current release by this machine's records, or null when it is: the newest run that
 * left a release live must be it, and it must have succeeded. No deploy to the environment may be in progress either:
 * its release could switch while the checks run (review of #404).
 */
function notCurrent(deps: SmokeDeps, run: DeployRecord): string | null {
  const { runs } = deps.services.store.deployRuns.list(run.projectId, {
    environmentKey: run.environmentKey,
    limit: CURRENT_LOOKBACK,
  }) ?? { runs: [] };
  if (runs.some((row) => !DEPLOY_FINAL_STATES.includes(row.run.state)))
    return 'A deploy to this environment is in progress';
  const live = runs.find((row) => row.run.live);
  return live?.run.deployId === run.deployId && run.state === 'succeeded'
    ? null
    : 'Smoke checks run only against the release that is live now';
}

/**
 * Whether the Server's own `current` still points at the deploy's release, read just before each code check: another
 * machine may have deployed since this one's records, or while the run's earlier checks ran (review of #404, #415).
 * `notCurrent` when it doesn't, null when the Server couldn't be read.
 */
async function liveOnServer(
  deps: SmokeDeps,
  deploy: DeployRecord,
  serverId: string,
  origin: OriginPort,
): Promise<true | 'notCurrent' | null> {
  const { path, strategy, releaseId } = deploy;
  if (releaseId === null) return true;
  try {
    const { current } = await withSession(
      () => deps.backend.open(serverId, origin),
      (session) => deps.backend.runner.read({ session, path, strategy }),
    );
    return current === releaseId ? true : 'notCurrent';
  } catch {
    return null;
  }
}

/** Where a run's checks run: the deploy, the linked connection, the window asking, and whether code may run there. */
interface Where {
  deploy: DeployRecord;
  connectionId: string | null;
  origin: OriginPort | null;
  /** The environment's effective `execute` rung is `block` (review of #404): code checks are refused. */
  codeBlocked: boolean;
}

/** The `database` connection linked to the environment, when one is and it still exists. */
function linkedConnection(deps: SmokeDeps, projectId: string, environmentKey: string): string | null {
  const { store } = deps.services;
  return (
    store.projectLinks
      .forProject(projectId, environmentKey)
      .filter((link) => link.applet === 'database' && link.kind === 'connection')
      .find((link) => store.connections.get(link.targetId) !== null)?.targetId ?? null
  );
}

/** `3 passed, 1 failed, 1 skipped`: the counts that aren't 0, passed always. */
const tally = (run: SmokeRunSummary): string =>
  [
    `${run.passed} passed`,
    ...(run.failed > 0 ? [`${run.failed} failed`] : []),
    ...(run.errors > 0 ? [`${run.errors} errored`] : []),
    ...(run.skipped > 0 ? [`${run.skipped} skipped`] : []),
  ].join(', ');

/** A run without its results, as lists and deploy.smoke.changed carry it. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- the results stay out of the summary
const summaryOf = ({ checks, ...summary }: SmokeRun): SmokeRunSummary => summary;

/** The run's counts from its results so far. */
function counted(run: SmokeRun, checks: SmokeCheckResult[]): SmokeRun {
  const count = (status: SmokeCheckResult['status']) => checks.filter((c) => c.status === status).length;
  return {
    ...run,
    checks,
    passed: count('passed'),
    failed: count('failed'),
    errors: count('error'),
    skipped: count('skipped'),
  };
}

export function createDeploySmoke(deps: SmokeDeps): DeploySmoke {
  const { services } = deps;
  const { store, logger } = services;
  const timing = deps.timing ?? SMOKE_TIMING;
  const active = new Map<string, { run: SmokeRun; controller: AbortController }>();

  const changed = (run: SmokeRun): void =>
    services.events.broadcast('deploy.smoke.changed', { run: summaryOf(run) });

  /** One check, by its kind; `opened` hears that a SQL check opened the linked connection. */
  async function runOne(
    check: DeploySmokeCheck,
    signal: AbortSignal,
    where: Where,
    opened: () => void,
  ): Promise<SmokeCheckResult> {
    if (check.kind === 'sql')
      return runSqlCheck(services, check, where.connectionId, where.origin, signal, opened);
    if (where.codeBlocked) return blankResult(check, 'error', 'refusedWrite', 0);
    const runner = smokeRunners().code;
    if (runner === undefined) return blankResult(check, 'skipped', 'codeUnavailable', null);
    const { serverId } = where.deploy;
    if (serverId === null || where.origin === null) return blankResult(check, 'error', 'connectionFailed', 0);
    const started = Date.now();
    const live = await liveOnServer(deps, where.deploy, serverId, where.origin);
    if (live !== true) return blankResult(check, 'error', live ?? 'connectionFailed', Date.now() - started);
    // Its time ran out while `current` was read: nothing starts.
    if (signal.aborted) return blankResult(check, 'error', 'timeout', Date.now() - started);
    const outcome = await runner.run({
      services,
      serverId,
      path: currentFolder(where.deploy),
      code: check.code,
      timeoutSeconds: codeSeconds(timing),
      origin: where.origin,
      signal,
    });
    return codeCheckResult(check, outcome, Date.now() - started);
  }

  /** What a finished run leaves: its timeline entry, and a notification when a check failed or errored. */
  function record(run: SmokeRun, target: UsableTarget): void {
    const state = run.state === 'running' ? 'error' : run.state;
    const link = formatDeepLink(
      {
        commandId: 'deploy.runSmokeChecks',
        project: target.project.fileName ?? target.project.name,
        env: run.environmentKey,
        payload: { deployId: run.deployId },
      },
      brand.executableName,
    );
    const failing = run.checks.filter((c) => c.status === 'failed' || c.status === 'error');
    const data: SmokeTimelineData = {
      smokeRunId: run.smokeRunId,
      deployId: run.deployId,
      trigger: run.trigger,
      outcome: state,
      passed: run.passed,
      failed: run.failed,
      errors: run.errors,
      skipped: run.skipped,
      failedIds: failing.map((c) => c.id),
    };
    const where = `${target.project.name} · ${target.environment.name}`;
    try {
      deps.timeline.append({
        projectId: run.projectId,
        environmentKey: run.environmentKey,
        applet: 'deploy',
        kind: 'smoke',
        outcome: state === 'passed' ? 'ok' : 'failed',
        summary: summaryLine(`smoke checks · ${tally(run)}`),
        targetRef: run.smokeRunId,
        rung: null,
        rungSource: null,
        link,
        data: { ...data },
      });
      if (failing.length > 0)
        deps.notifications.post({
          applet: 'deploy',
          level: 'error',
          title: `Smoke checks ${state === 'failed' ? 'failed' : 'couldn’t all run'} on ${where}`,
          body: `${failing.length} of ${run.checks.length} ${state === 'failed' ? 'failed' : 'didn’t pass'}: ${failing.map((c) => c.name).join(', ')}`,
          link,
          projectId: run.projectId,
          environmentKey: run.environmentKey,
        });
    } catch (error) {
      // The Project may have gone meanwhile, as a deploy's recorder allows.
      logger.warn('Recording a smoke run failed', {
        smokeRunId: run.smokeRunId,
        code: isSuiteError(error) ? error.code : undefined,
      });
    }
  }

  async function execute(
    start: SmokeRun,
    checks: DeploySmokeCheck[],
    where: Where,
    target: UsableTarget,
    controller: AbortController,
  ): Promise<void> {
    let run = start;
    let opened = false;
    const results = await runChecks(
      checks,
      (check, signal) => runOne(check, signal, where, () => (opened = true)),
      {
        timing,
        signal: controller.signal,
        onResult: (so) => {
          run = counted(run, [...so]);
          active.set(run.smokeRunId, { run, controller });
          changed(run);
        },
      },
    );
    // A run after a deploy lets go of the production connection it opened; a window that has it open keeps it.
    if (opened && run.trigger === 'afterDeploy' && where.connectionId !== null && where.origin !== null)
      await services.connections.close(where.connectionId, where.origin).catch((error: unknown) =>
        logger.warn('Closing the smoke run’s connection failed', {
          smokeRunId: run.smokeRunId,
          code: isSuiteError(error) ? error.code : undefined,
        }),
      );
    run = { ...counted(run, results), state: runState(results), finishedAt: new Date().toISOString() };
    active.delete(run.smokeRunId);
    try {
      store.deploySmokeRuns.put(run);
      store.deploySmokeRuns.prune(run.projectId, run.environmentKey, SMOKE_RUNS_KEPT);
    } catch (error) {
      // The deploy run (and so its Project) may have gone while the checks ran.
      logger.warn('Storing a smoke run failed', {
        smokeRunId: run.smokeRunId,
        code: isSuiteError(error) ? error.code : undefined,
      });
    }
    changed(run);
    record(run, target);
  }

  /** The run in progress for this deploy, when there is one. */
  const runningFor = (deployId: string): { smokeRunId: string } | null => {
    const entry = [...active.values()].find(({ run }) => run.deployId === deployId);
    return entry ? { smokeRunId: entry.run.smokeRunId } : null;
  };

  async function start(
    deployId: string,
    origin: OriginPort | null,
    trigger: SmokeTrigger = 'user',
  ): Promise<{ smokeRunId: string }> {
    const deploy = store.deployRuns.get(deployId)?.run;
    if (!deploy) throw suiteError('NOT_FOUND', `Deploy ${deployId} not found`);
    const running = runningFor(deployId);
    if (running) return running;
    const why = notCurrent(deps, deploy);
    if (why !== null)
      throw refusal(
        'INVALID_INPUT',
        'notCurrent',
        why,
        'Run them from the deploy that put the live release in place.',
      );
    const target = await usableTarget(deps.targets, deploy.projectId, deploy.environmentKey, 'approved');
    // The deploy went to the environment as it is now: one of its Servers, at its path (review of #404).
    if (
      deploy.serverId === null ||
      !target.servers.some((server) => server.id === deploy.serverId) ||
      deploy.path !== target.settings.path
    )
      throw refusal(
        'INVALID_INPUT',
        'notCurrent',
        'That deploy went to another Server or path than the environment deploys to now',
      );
    const checks = target.recipe.smoke?.checks ?? [];
    if (checks.length === 0)
      throw refusal('INVALID_INPUT', 'noSmokeChecks', 'The deploy recipe lists no smoke checks');
    const { rungs } = await deps.targets.protection.effective({
      projectId: deploy.projectId,
      environmentKey: deploy.environmentKey,
    });
    // Another start may have begun one while the target was read.
    const begun = runningFor(deployId);
    if (begun) return begun;
    const run: SmokeRun = {
      smokeRunId: `smoke_${randomUUID()}`,
      deployId,
      projectId: deploy.projectId,
      environmentKey: deploy.environmentKey,
      trigger,
      state: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      passed: 0,
      failed: 0,
      errors: 0,
      skipped: 0,
      checks: [],
    };
    const controller = new AbortController();
    active.set(run.smokeRunId, { run, controller });
    changed(run);
    const where: Where = {
      deploy,
      connectionId: linkedConnection(deps, deploy.projectId, deploy.environmentKey),
      origin,
      codeBlocked: rungs.execute === 'block',
    };
    void execute(run, checks, where, target, controller).catch((error: unknown) => {
      active.delete(run.smokeRunId);
      logger.error('A smoke run failed', {
        smokeRunId: run.smokeRunId,
        code: isSuiteError(error) ? error.code : undefined,
      });
    });
    return { smokeRunId: run.smokeRunId };
  }

  return {
    run: start,

    get(smokeRunId) {
      const run = active.get(smokeRunId)?.run ?? store.deploySmokeRuns.get(smokeRunId);
      if (!run) throw suiteError('NOT_FOUND', `Smoke run ${smokeRunId} not found`);
      return run;
    },

    async list(projectId, environmentKey) {
      const project = await deps.targets.projects.get(projectId);
      if (!project.environments.some((e) => e.key === environmentKey))
        throw suiteError('NOT_FOUND', `Environment "${environmentKey}" not found in ${project.name}`);
      const running = [...active.values()]
        .map((entry) => entry.run)
        .filter((run) => run.projectId === projectId && run.environmentKey === environmentKey)
        .map(summaryOf)
        .reverse();
      const stored = store.deploySmokeRuns.list(projectId, environmentKey, SMOKE_RUNS_KEPT);
      return { runs: [...running, ...stored].slice(0, SMOKE_RUNS_KEPT) };
    },

    afterDeploy(deploy, origin) {
      if (deploy.kind !== 'deploy' || deploy.state !== 'succeeded') return;
      void (async () => {
        const target = await usableTarget(deps.targets, deploy.projectId, deploy.environmentKey, 'reachable');
        if (target.settings.smokeAfterDeploy !== true || (target.recipe.smoke?.checks ?? []).length === 0)
          return;
        await start(deploy.deployId, origin, 'afterDeploy');
      })().catch((error: unknown) => {
        logger.warn('Smoke checks after a deploy didn’t start', {
          deployId: deploy.deployId,
          code: isSuiteError(error) ? error.code : undefined,
        });
      });
    },

    closeAll() {
      for (const { controller } of active.values()) controller.abort();
    },
  };
}
