import {
  suiteError,
  type DeployCheck,
  type DeployHistoryEntry,
  type DeployLock,
  type DeployPending,
  type DeployProjectSection,
  type DeployRelease,
  type DeployTarget,
  type ProvisionCheck,
  type ProvisionContext,
  type ProvisionPlan,
  type ProvisionProfile,
  type Server,
  type ServerBackup,
  type ServerManagedState,
  type ServerProbe,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { releaseGates } from '#core/gates';
import { runtimeInternals } from '#core/runtime/internals';
import { onLifecycle } from '#core/runtime/lifecycle';
import { registerEnvironmentTargets } from '#core/servers/environment-targets';
import { registerServerChanges } from '#core/servers/changes';
import { MONITOR_CHANNEL_KEYS } from '#core/servers/monitor-watch';
import { registerServerApps } from '#core/servers/server-apps';
import { probeServer } from '#core/servers/probe';
import { bashCommand, withSignal } from '#core/servers/remote';
import type { CoreServices, EventBus, OriginPort } from '#core/services';
import type { StoredSecret } from '#core/store/types';
import { writeChosenStream } from '#core/util/chosen-file';
import { createServerAudits, type ServerAudits } from './audit/audit';
import { deployBackend, deployer, type DeployBackend } from './backend';
import { liveReleaseOf } from './active';
import { createDeployCi, type DeployCi } from './ci/ci';
import { DUMP_MISSING_EXIT, dumpReadScript, listBackups } from './changes/areas/backup-read';
import { createServerChanges, type ServerChanges } from './changes/plan';
import { createDeployEnv, environmentTarget, type DeployEnv } from './env';
import { createDeployHeartbeats, type DeployHeartbeats } from './heartbeats';
import { inspectTarget, lockView } from './inspect';
import { createServerJobs, type ServerJobs } from './jobs/jobs';
import { createJobRunner } from './jobs/protocol';
import { requireRoot, type RootPrivilege } from './jobs/privilege';
import { createJobRecorder } from './jobs/records';
import { pendingCommits } from './pending';
import { createProvisionCheck } from './provision/check';
import { createProvisionPlanner } from './provision/plan';
import { createProvisionRuns, type ProvisionRuns } from './provision/run';
import { readRecipe, saveRecipe, suggestRecipe } from './recipe';
import { approveRecipe, recipeUse, renderedApproval } from './recipe-approval';
import { serverApps } from './server-apps';
import { refusal } from './refusals';
import { createDeployRepoKeys, type DeployRepoKeys } from './repo-key';
import type { ServerDeployState } from './runner/types';
import { createDeployRuns, type DeployRuns } from './runs';
import { releasesView } from './server';
import { createDeploySmoke, type DeploySmoke } from './smoke/service';
import { createDeployRecorder } from './timeline';
import { localSource } from './upload';
import {
  onOneServer,
  rungInfo,
  targetInfos,
  usableTarget,
  type TargetDeps,
  type UsableTarget,
} from './targets';
import { approveWrite } from './write-approval';

// The deploy applet's core service (deploy applet design §3), created on first use per core like the code applet's:
// the recipe in the project file, the targets and their checks, what each Server's deploy folder holds, its lock, and
// the runs; and the Server page's probe, change sets and their jobs (deploy Phase 2 plan §3.1–§3.3). Windows that go
// away stop getting a run's or a job's events; the runs and jobs themselves go on, on the Server (D2).

type Environment = { projectId: string; environmentKey: string; serverId?: string };
type Bounded<T> = { items: T[]; truncated: boolean };

export interface DeployService {
  recipe: {
    get(projectId: string): Promise<{
      section: DeployProjectSection | null;
      state: 'ok' | 'absent' | 'invalid';
      error: { path: string; message: string } | null;
    }>;
    suggest(projectId: string): Promise<DeployProjectSection>;
    save(projectId: string, section: DeployProjectSection): Promise<void>;
    approve(params: Environment, origin: OriginPort, signal: AbortSignal): Promise<void>;
  };
  targets(projectId: string): Promise<DeployTarget[]>;
  inspect(params: Environment, origin: OriginPort, signal: AbortSignal): Promise<DeployCheck[]>;
  releases(
    params: Environment,
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<{
    current: string | null;
    releases: Bounded<DeployRelease>;
    history: Bounded<DeployHistoryEntry>;
  }>;
  /** deploy.pending (UI-8): what waits on the environment's branch, in this machine's Project folder. */
  pending(params: Environment, origin: OriginPort, signal: AbortSignal): Promise<DeployPending>;
  breakLock(
    params: Environment & { deployId: string },
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<void>;
  runs: DeployRuns;
  /** Smoke checks (deploy Phase 4 plan §3.1.2). */
  smoke: DeploySmoke;
  servers: {
    /** NOT_FOUND for a Server that isn't saved. */
    probe(serverId: string, origin: OriginPort, signal: AbortSignal): Promise<ServerProbe>;
    state(serverId: string, origin: OriginPort, signal: AbortSignal): Promise<ServerManagedState>;
  };
  /** Backup timers (deploy Phase 4 plan §3.4): their change sets are `changes`'; NOT_FOUND for a Server not saved. */
  backups: {
    list(serverId: string, origin: OriginPort, signal: AbortSignal): Promise<{ backups: ServerBackup[] }>;
    /**
     * A dump copied as it is to `file` (WP 15.28), a path the handler's grant check resolved: root reads it on the
     * Server, and it streams into the file, which takes its name only once the read ended well. NOT_FOUND
     * `backupDumpMissing` when the dump isn't there.
     */
    download(
      serverId: string,
      dump: { slug: string; name: string; beforeRestore: boolean; file: string },
      origin: OriginPort,
      signal: AbortSignal,
    ): Promise<{ bytes: number }>;
  };
  /** Heartbeats (deploy Phase 4 plan §3.5): their URLs, write-only, and the list; their change sets are `changes`'. */
  heartbeats: Pick<DeployHeartbeats, 'list' | 'setUrl'>;
  jobs: ServerJobs;
  changes: ServerChanges;
  /** The `.env` keys and the deploy key (deploy Phase 2 plan §3.6). */
  env: DeployEnv;
  repoKey: DeployRepoKeys;
  /** Provisioning (deploy Phase 3 plan §3.1–§3.3): the check, the plan and its runs. */
  provision: {
    check(serverId: string, origin: OriginPort, signal: AbortSignal): Promise<ProvisionCheck>;
    plan(
      params: { serverId: string; profile: ProvisionProfile; context?: ProvisionContext | undefined },
      origin: OriginPort,
      signal: AbortSignal,
    ): Promise<ProvisionPlan>;
    discard(planId: string): void;
    runs: ProvisionRuns;
  };
  /** The read-only security audit (deploy Phase 4 plan §3.3) and each Server's last one. */
  audit: ServerAudits;
  /** Push-to-deploy (deploy Phase 4 plan §3.6). */
  ci: DeployCi;
}

const services = new WeakMap<CoreServices, DeployService>();

// Sites Phase 3 plan §3.5: `sites` compares a local site with its environment's server; deploy says where that
// environment's `.env` lives, for any core, whether or not its deploy service has started.
registerEnvironmentTargets((core, query) => {
  const { projects, protection } = runtimeInternals(core);
  return environmentTarget({ store: core.store, projects, protection }, query);
});

// Monitor applet design §3: deploy says which apps a Server runs, for any core, whether or not its deploy service has
// started.
registerServerApps((core, serverId) => {
  const { projects, protection, servers } = runtimeInternals(core);
  return serverApps(
    { store: core.store, projects, protection, runner: deployBackend(servers).runner },
    serverId,
  );
});

// Monitor applet design §4.9: deploy's engine plans, applies and follows a server's upkeep for the monitor applet, for
// any core.
registerServerChanges((core) => {
  const { changes, jobs } = deployService(core);
  return {
    async plan(serverId, request, origin, signal) {
      const { changeSet, detail } = await changes.planDetailed(serverId, request, origin, signal);
      if (detail === null) throw new Error(`The ${request.area} area says nothing of its plan`);
      return { changeSet, detail };
    },
    apply: (changeSetId, hash, origin, signal) => changes.apply(changeSetId, hash, origin, signal),
    onJobEnd: (jobId, listener) => jobs.onEnd(jobId, listener),
    cancelReboot: (serverId, origin, signal) => changes.cancelReboot(serverId, origin, signal),
  };
});

export function deployService(core: CoreServices): DeployService {
  const existing = services.get(core);
  if (existing) return existing;
  const created = createDeployService(core, deployBackend(runtimeInternals(core).servers));
  services.set(core, created);
  return created;
}

/** The lock `deployId` holds on the Server, as the UI shows it, when it is breakable now; refused otherwise. */
function breakableLock(
  state: ServerDeployState,
  deployId: string,
  label: string,
  stageTimeoutMinutes: number,
): DeployLock {
  if (state.lock === null)
    throw refusal('INVALID_INPUT', 'notLocked', `No deploy holds the lock on ${label}`);
  if (state.lock.deployId !== deployId)
    throw refusal(
      'INVALID_INPUT',
      'lockOwnerMismatch',
      `The lock on ${label} belongs to deploy ${state.lock.deployId}`,
    );
  const lock = lockView(state.lock, Date.now(), stageTimeoutMinutes);
  if (!lock.breakable)
    throw refusal(
      'INVALID_INPUT',
      'lockNotBreakable',
      `${lock.by}’s deploy is still ${lock.state}`,
      'Only an abandoned deploy’s lock can be broken.',
    );
  return lock;
}

function createDeployService(core: CoreServices, backend: DeployBackend): DeployService {
  const internals = runtimeInternals(core);
  const { projects, protection } = internals;
  const targetDeps: TargetDeps = { store: core.store, projects, protection };
  const smoke = createDeploySmoke({
    services: core,
    targets: targetDeps,
    backend,
    timeline: internals.timeline,
    notifications: internals.notifications,
  });
  const runs = createDeployRuns({
    services: core,
    targets: targetDeps,
    protection,
    gates: releaseGates(core),
    recorder: createDeployRecorder({
      timeline: internals.timeline,
      notifications: internals.notifications,
      logger: core.logger,
    }),
    backend,
    by: deployer(),
    succeeded: (run, origin) => smoke.afterDeploy(run, origin),
  });
  // A provisioning run follows its module jobs through deploy.job.changed, and its own notification stands for theirs.
  let provisionRuns: ProvisionRuns | null = null;
  const jobEvents: EventBus = {
    broadcast(event, payload) {
      core.events.broadcast(event, payload);
      if (event === 'deploy.job.changed')
        provisionRuns?.jobChanged((payload as { job: Parameters<ProvisionRuns['jobChanged']>[0] }).job);
    },
    toOrigin: (origin, event, payload) => core.events.toOrigin(origin, event, payload),
  };
  const recordJob = createJobRecorder({
    timeline: internals.timeline,
    notifications: internals.notifications,
    store: core.store,
    logger: core.logger,
  });
  const jobs = createServerJobs({
    store: core.store,
    events: jobEvents,
    logger: core.logger,
    record: (job) => {
      if (provisionRuns?.owns(job.jobId) !== true) recordJob(job);
    },
    open: (serverId, origin, signal, login) => backend.open(serverId, origin, signal, login),
    runner: createJobRunner(),
  });
  const decrypt = async ({ ciphertext }: StoredSecret) =>
    (await core.main.main.secrets.decrypt({ ciphertext })).plaintext;
  const heartbeats = createDeployHeartbeats({
    store: core.store,
    encrypt: (plaintext) => core.secrets.encrypt(plaintext),
    decrypt,
    open: (serverId, origin, signal) => backend.open(serverId, origin, signal),
  });
  const changes = createServerChanges({
    store: core.store,
    projects,
    protection,
    jobs,
    open: (serverId, origin, signal) => backend.open(serverId, origin, signal),
    // The monitor watcher's channels (monitor applet design §4.10) are the Server's secrets too: read only to render
    // the file its job writes.
    secret: (serverId, key) => {
      if (key !== MONITOR_CHANNEL_KEYS.webhook && key !== MONITOR_CHANNEL_KEYS.email)
        return heartbeats.secret(serverId, key);
      const stored = core.store.serverSecrets.get(serverId, key);
      return stored === null ? Promise.resolve(null) : decrypt(stored);
    },
    keep: (serverId, key, value) => heartbeats.keep(serverId, key, value),
    by: deployer(),
    recipeApproval: async (projectId, environmentKey, rendered) =>
      renderedApproval(
        core.store,
        recipeUse(await usableTarget(targetDeps, projectId, environmentKey, 'reachable')),
        rendered,
      ),
  });
  const open = (serverId: string, origin: OriginPort, signal?: AbortSignal) =>
    backend.open(serverId, origin, signal);
  const planner = createProvisionPlanner({ store: core.store, projects, protection, changes, open });
  provisionRuns = createProvisionRuns({
    store: core.store,
    events: core.events,
    logger: core.logger,
    protection,
    planner,
    changes,
    jobs,
    timeline: internals.timeline,
    notifications: internals.notifications,
  });
  const provision: DeployService['provision'] = {
    check: createProvisionCheck({ store: core.store, projects, open }),
    plan: ({ serverId, profile, context }, origin, signal) =>
      planner.plan(serverId, profile, context, origin, signal),
    discard: (planId) => planner.discard(planId),
    runs: provisionRuns,
  };
  onLifecycle(core, {
    releaseOrigin: (origin) => {
      runs.releaseOrigin(origin);
      jobs.releaseOrigin(origin);
      provision.runs.releaseOrigin(origin);
    },
    close: () => {
      runs.closeAll();
      smoke.closeAll();
      jobs.closeAll();
      provision.runs.closeAll();
    },
  });

  const openServer = (serverId: string, origin: OriginPort, signal: AbortSignal) =>
    backend.open(serverId, origin, signal);

  /**
   * One Server of the target (deploy Phase 2 plan §3.7: the one asked for, else the migrate one), as that Server alone:
   * its checks, its folder and its lock are its own.
   */
  async function oneServer(params: Environment): Promise<UsableTarget> {
    return onOneServer(
      await usableTarget(targetDeps, params.projectId, params.environmentKey, 'reachable'),
      params.serverId,
    );
  }

  /** The server's metadata folder, over one session closed after. */
  async function readServer(params: Environment, origin: OriginPort, signal: AbortSignal) {
    const target = await oneServer(params);
    const session = await backend.open(target.server.id, origin, signal);
    try {
      const state = await backend.runner.read({
        session,
        path: target.settings.path,
        strategy: target.recipe.strategy,
      });
      return { target, session, state };
    } catch (error) {
      await session.close();
      throw error;
    }
  }

  /** The Server's releases, over one session closed after: the script strategy keeps none. */
  async function readReleases(params: Environment, origin: OriginPort, signal: AbortSignal) {
    const target = await oneServer(params);
    if (target.recipe.strategy === 'script')
      throw refusal('INVALID_INPUT', 'noReleases', 'The script strategy keeps no releases');
    const { session, state } = await readServer(params, origin, signal);
    await session.close();
    return { target, state };
  }

  /**
   * `use` over a session to a saved Server as root (`sudoRequired` before anything is read, as a change set's plan),
   * closed after: NOT_FOUND for a Server that isn't saved. A backup's dumps are root's alone (0700).
   */
  async function asRootOn<T>(
    serverId: string,
    origin: OriginPort,
    signal: AbortSignal,
    use: (session: SshSession, root: RootPrivilege, server: Server) => Promise<T>,
  ): Promise<T> {
    const server = core.store.servers.get(serverId);
    if (!server) throw suiteError('NOT_FOUND', `Server ${serverId} not found`);
    const session = await backend.open(serverId, origin, signal);
    try {
      const { privilege } = await probeServer(session, signal);
      return await use(session, requireRoot(privilege, server.user), server);
    } finally {
      await session.close();
    }
  }

  return {
    recipe: {
      async get(projectId) {
        const read = await readRecipe(core.store, await projects.get(projectId));
        return {
          section: read.state === 'ok' ? read.section : null,
          state: read.state,
          error: read.state === 'invalid' ? read.error : null,
        };
      },
      async suggest(projectId) {
        return suggestRecipe(await projects.get(projectId));
      },
      async save(projectId, section) {
        await saveRecipe(await projects.get(projectId), section);
        core.events.broadcast('projects.changed', { projectId, reason: 'file' });
      },
      async approve({ projectId, environmentKey }, origin, signal) {
        const target = await usableTarget(targetDeps, projectId, environmentKey, 'reachable');
        await approveRecipe(
          target,
          { windowId: origin.windowId, signal },
          { store: core.store, main: core.main },
        );
      },
    },

    async targets(projectId) {
      const { project, targets } = await targetInfos(targetDeps, projectId);
      const listed: DeployTarget[] = [];
      for (const { environment, settings, servers, problem } of targets)
        listed.push({
          environmentKey: environment.key,
          settings,
          server: servers[0] ? { id: servers[0].id, name: servers[0].name } : null,
          servers,
          problem,
          rung: await rungInfo(protection, project.id, environment.key),
          lastRun: runs.lastRun(project.id, environment.key),
        });
      return listed;
    },

    async inspect(params, origin, signal) {
      const target = await oneServer(params);
      return inspectTarget(target, {
        open: () => backend.open(target.server.id, origin, signal),
        read: (session) =>
          backend.runner.read({ session, path: target.settings.path, strategy: target.recipe.strategy }),
        now: () => Date.now(),
        signal,
      });
    },

    async releases(params, origin, signal) {
      return releasesView((await readReleases(params, origin, signal)).state);
    },

    async pending(params, origin, signal) {
      const { target, state } = await readReleases(params, origin, signal);
      return pendingCommits(
        localSource(target.project.rootPath),
        target.branch,
        liveReleaseOf(state),
        target.recipe.migrate !== null,
      );
    },

    async breakLock(params, origin, signal) {
      const { target, session, state } = await readServer(params, origin, signal);
      try {
        const { label } = target;
        const lock = breakableLock(state, params.deployId, label, target.recipe.timeoutMinutes);
        // The `write` rung, with the lock's details as its preview (production's `write` rung is `preview`, §3.6).
        await approveWrite(
          protection,
          {
            target: label,
            context: { projectId: params.projectId, environmentKey: params.environmentKey },
            summary: `Break the lock of deploy ${lock.deployId} (${lock.by}, ${lock.state} since ${lock.since})`,
            payload: lock,
          },
          origin,
          signal,
        );
        // The prompt may have stayed open while the deploy went on (approved and activating, say): break only the lock
        // the user approved breaking, still as it was and still breakable (review of #154). The cleanup checks the lock
        // once more on the server, as it removes it, for an approval landing between this read and the cleanup.
        const again = await backend.runner.read({
          session,
          path: target.settings.path,
          strategy: target.recipe.strategy,
        });
        const still = breakableLock(again, params.deployId, label, target.recipe.timeoutMinutes);
        const changed = () =>
          refusal(
            'INVALID_INPUT',
            'lockNotBreakable',
            `The lock on ${label} changed while you were asked`,
            'Run the checks again to see the lock as it is now.',
          );
        if (still.state !== lock.state || still.since !== lock.since) throw changed();
        const broken = await backend.runner.cleanup({
          session,
          path: target.settings.path,
          strategy: target.recipe.strategy,
          deployId: still.deployId,
          releaseId: again.lock?.releaseId ?? null,
          lock: { state: still.state, since: still.since },
        });
        if (!broken) throw changed();
        runs.lockBroken(still.deployId);
      } finally {
        await session.close();
      }
    },

    runs,
    smoke,

    servers: {
      async probe(serverId, origin, signal) {
        if (!core.store.servers.get(serverId)) throw suiteError('NOT_FOUND', `Server ${serverId} not found`);
        const session = await backend.open(serverId, origin, signal);
        try {
          return await probeServer(session, signal);
        } finally {
          await session.close();
        }
      },
      state: (serverId, origin, signal) => changes.state(serverId, origin, signal),
    },

    backups: {
      list: (serverId, origin, signal) =>
        asRootOn(serverId, origin, signal, async (session, root) => ({
          backups: await listBackups(session, root, signal),
        })),

      download: (serverId, { slug, name, beforeRestore, file }, origin, signal) =>
        asRootOn(serverId, origin, signal, async (session, root, server) => {
          const remote = await session.spawn(
            bashCommand(dumpReadScript(root, slug, name, beforeRestore)),
            withSignal(signal),
          );
          remote.stdin.end();
          remote.stderr.resume();
          const bytes = await writeChosenStream(file, remote.stdout, {
            extensions: ['.gz'],
            what: 'the dump',
            ended: async () => {
              const { code } = await remote.exited;
              if (code === DUMP_MISSING_EXIT)
                throw refusal('NOT_FOUND', 'backupDumpMissing', `${name} isn’t on ${server.name} any more`);
              if (code !== 0) throw suiteError('TOOL_FAILED', `Could not read ${name} on ${server.name}.`);
            },
          });
          return { bytes };
        }),
    },

    // Never `secret`: a URL goes only to the change-set engine.
    heartbeats: {
      list: (serverId, origin, signal) => heartbeats.list(serverId, origin, signal),
      setUrl: (params) => heartbeats.setUrl(params),
    },

    jobs,
    changes,
    env: createDeployEnv({ target: oneServer, protection, open: openServer, store: core.store }),
    repoKey: createDeployRepoKeys({ target: oneServer, protection, open: openServer }),
    provision,
    audit: createServerAudits({ store: core.store, open }),
    ci: createDeployCi({
      target: (params) => usableTarget(targetDeps, params.projectId, params.environmentKey, 'reachable'),
      store: core.store,
      protection,
      open: openServer,
      openHop: (serverId, hop, origin, signal) => backend.openHop(serverId, hop, origin, signal),
      copySecret: async (secret, signal) => (await core.main.main.copySecret({ secret }, { signal })).copied,
      timeline: internals.timeline,
      logger: core.logger,
    }),
  };
}
