import { randomUUID } from 'node:crypto';

import {
  isSameMachine,
  isSuiteError,
  PROVISION_RUN_JOB_IDS_MAX,
  suiteError,
  type ProvisionRun,
  type ProvisionRunModule,
  type ServerJob,
  type ServerJobSummary,
  type SuiteError,
} from '@suite/contracts';

import type { NotificationsService } from '#core/notifications/service';
import type { Protection } from '#core/runtime/protection';
import type { EventBus, Logger, OriginPort } from '#core/services';
import {
  provisionRunSummary,
  UNFINISHED_PROVISION_RUN_STATES,
  UNFINISHED_SERVER_JOB_STATES,
  type AppStore,
  type ProvisionRunItem,
  type StoredProvisionRun,
} from '#core/store/types';
import type { TimelineService } from '#core/timeline/service';
import { errorOf } from '../active';
import { bindingOf, stale, type ServerBinding, type ServerChanges } from '../changes/plan';
import type { ServerJobs } from '../jobs/jobs';
import { refusal } from '../refusals';
import { refuseLogins, summaryOf, type ProvisionPlanner } from './plan';
import { createProvisionRecorder, provisionLink, type ProvisionRecorder } from './records';

// A provisioning run (deploy Phase 3 plan §3.3, review of #315): deploy.provision.apply walks the `provision` rung once
// for the plan's hash, then the run applies one job per approved change set, in module order. Before each, the planner
// plans that change set again over a new session: identical, its job starts (changes.start: a guarded one's recheck,
// then the job); now in place, it is skipped; anything else stops the run `failed` (`changedSincePlan`), with nothing
// of it or after it started. A job that fails, reverts or is cancelled ends the run; the modules before it stay, each
// left the Server valid. The run follows its jobs through deploy.job.changed (jobChanged).
//
// A run this core lost (a restart, a Server it couldn't reach, its window gone) is `detached`: deploy.provision.get
// only follows its current job again, as deploy.jobs.get does, and records how that job ended; nothing but
// deploy.provision.resume, an explicit Continue, starts its next job, and resume never approves anything.

export interface ProvisionRunsDeps {
  store: Pick<
    AppStore,
    'servers' | 'serverSecrets' | 'provisionRuns' | 'serverJobs' | 'settings' | 'projects'
  >;
  events: Pick<EventBus, 'broadcast'>;
  logger: Logger;
  protection: Pick<Protection, 'requireApproval'>;
  planner: Pick<ProvisionPlanner, 'stored' | 'take' | 'register' | 'recheck'>;
  changes: Pick<ServerChanges, 'start'>;
  jobs: Pick<ServerJobs, 'get' | 'cancel'>;
  timeline: Pick<TimelineService, 'append'>;
  notifications: Pick<NotificationsService, 'post'>;
  now?: () => Date;
}

export interface ProvisionRuns {
  /** PREVIEW_REQUIRED unless `hash` is a kept plan's that is still valid; INVALID_INPUT `provisionRunning`. */
  apply(
    planId: string,
    hash: string,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<{ provisionId: string }>;
  /** Read-only: follows a detached run's current job again (deploy.jobs.get), and never starts one. */
  get(provisionId: string, origin: OriginPort): Promise<ProvisionRun>;
  /** INVALID_INPUT `alreadyFinished` for a finished run, `notWaiting` for one that isn't detached. */
  resume(provisionId: string, origin: OriginPort): Promise<ProvisionRun>;
  list(params: { serverId: string; cursor?: string; limit: number }): {
    runs: ReturnType<typeof provisionRunSummary>[];
    nextCursor: string | null;
  };
  /** INVALID_INPUT `alreadyFinished` for a finished run. */
  cancel(provisionId: string, origin: OriginPort): Promise<void>;
  /** A server job changed (deploy.job.changed): the run whose job it is follows it. */
  jobChanged(job: ServerJobSummary): void;
  /** The job is an unfinished run's: the run's own notification stands for it. */
  owns(jobId: string): boolean;
  releaseOrigin(origin: OriginPort): void;
  closeAll(): void;
}

/** A run this core knows of that hasn't ended. */
interface Active {
  row: StoredProvisionRun;
  /** The window that applied or resumed it: sessions open for it, and it proves guarded changes. */
  origin: OriginPort | null;
  /** The loop that starts its jobs is running. */
  driving: boolean;
  cancelling: boolean;
  /** The job the loop waits on, and what to call when it ends or is lost (null). */
  waiter: { jobId: string; settle: (job: ServerJob | null) => void } | null;
}

const FINAL_JOB = (state: ServerJob['state']): boolean => !UNFINISHED_SERVER_JOB_STATES.includes(state);
const isFinal = (run: ProvisionRun): boolean => !UNFINISHED_PROVISION_RUN_STATES.includes(run.state);
/** What makes a run wait for Continue rather than fail: the Server, gone for now. */
const TRANSIENT: ReadonlySet<string> = new Set([
  'CONNECTION_LOST',
  'TIMEOUT',
  'SSH_CONNECT_FAILED',
  'SSH_TUNNEL_FAILED',
]);

/** The run's error as the UI words it: its code, message and hint, and its reason (DEPLOY_REASONS), nothing more. */
function runError(error: unknown): SuiteError {
  if (!isSuiteError(error)) return errorOf(error);
  const reason = (error.data as { reason?: unknown } | undefined)?.reason;
  return {
    code: error.code,
    message: error.message,
    retryable: error.retryable,
    ...(error.hint === undefined ? {} : { hint: error.hint }),
    ...(typeof reason === 'string' ? { data: { reason } } : {}),
  };
}

export function createProvisionRuns(deps: ProvisionRunsDeps): ProvisionRuns {
  const { store, events, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const recorder: ProvisionRecorder = createProvisionRecorder({ ...deps, now });
  const active = new Map<string, Active>();
  /** Each started job of an unfinished run, to its run. */
  const jobRuns = new Map<string, string>();
  let closed = false;

  // A core that restarted lost every run it was following: they wait, detached, for get to follow and resume to go on.
  for (const row of store.provisionRuns.unfinished()) {
    const detached: StoredProvisionRun = { ...row, run: { ...row.run, state: 'detached' } };
    store.provisionRuns.put(detached);
    track(detached, null);
  }

  function track(row: StoredProvisionRun, origin: OriginPort | null): Active {
    const a: Active = { row, origin, driving: false, cancelling: false, waiter: null };
    active.set(row.run.provisionId, a);
    for (const item of row.plan.items) if (item.jobId !== null) jobRuns.set(item.jobId, row.run.provisionId);
    return a;
  }

  function save(a: Active): void {
    try {
      store.provisionRuns.put(structuredClone(a.row));
    } catch (error) {
      // The Server's record may have gone meanwhile; the run's jobs go on on the Server.
      logger.warn('Saving a provisioning run failed', {
        provisionId: a.row.run.provisionId,
        error: error instanceof Error ? error.name : typeof error,
      });
    }
    events.broadcast('deploy.provision.changed', { run: provisionRunSummary(a.row.run) });
  }

  const moduleOf = (a: Active, item: ProvisionRunItem): ProvisionRunModule =>
    a.row.run.modules.find((m) => m.id === item.module)!;

  /** The item the run is at: a started one, else the next pending one. */
  const currentItem = (a: Active): ProvisionRunItem | undefined =>
    a.row.plan.items.find((i) => i.state === 'started') ??
    a.row.plan.items.find((i) => i.state === 'pending');

  function end(a: Active, state: 'succeeded' | 'failed' | 'cancelled', error: SuiteError | null): void {
    const { run } = a.row;
    if (isFinal(run)) return;
    for (const module of run.modules)
      if (['pending', 'running', 'waitingGuard'].includes(module.state)) module.state = 'stopped';
    Object.assign(run, { state, error, currentModule: null, finishedAt: now().toISOString() });
    active.delete(run.provisionId);
    for (const item of a.row.plan.items) if (item.jobId !== null) jobRuns.delete(item.jobId);
    a.waiter = null;
    save(a);
    try {
      store.provisionRuns.prune(run.serverId, store.settings.get()['deploy.historyLimit']);
    } catch {
      // Pruning never fails a run.
    }
    recorder.finished(structuredClone(run), a.row.plan.rung);
    logger.info('Provisioning finished', {
      provisionId: run.provisionId,
      state,
      failedModule: run.failedModule,
      code: error?.code,
    });
  }

  /** The core can't go on with the run for now: it waits, detached, for get to follow it and resume to go on. */
  function detach(a: Active, error: SuiteError | null): void {
    Object.assign(a.row.run, { state: 'detached', error, currentModule: null });
    a.driving = false;
    save(a);
  }

  /**
   * A run no loop drives, once its current job ended well: `succeeded` when nothing is left to start (review of #330),
   * else detached, waiting for Continue.
   */
  function settled(a: Active): void {
    if (currentItem(a) === undefined) end(a, 'succeeded', null);
    else detach(a, null);
  }

  /** Stops the run at `item`'s module: its change set never started, or differs from the one approved. */
  function stopAt(a: Active, item: ProvisionRunItem, error: unknown): void {
    const module = moduleOf(a, item);
    if (isSuiteError(error) && (error.retryable || TRANSIENT.has(error.code))) {
      // Resume plans this change set again: its module waits as it did.
      if (module.jobIds.length === 0) module.state = 'pending';
      return detach(a, runError(error));
    }
    module.state = 'stopped';
    a.row.run.failedModule = item.module;
    end(a, 'failed', runError(error));
  }

  /** Records how `item`'s job ended: the next item when it succeeded, else the run ends. Answers whether it goes on. */
  function jobEnded(a: Active, item: ProvisionRunItem, job: ServerJob): boolean {
    const module = moduleOf(a, item);
    if (job.state === 'succeeded') {
      item.state = 'succeeded';
      if (a.row.run.state === 'waitingGuard') a.row.run.state = 'running';
      const rest = a.row.plan.items.some((i) => i.module === item.module && i.state === 'pending');
      module.state = rest ? 'running' : 'succeeded';
      save(a);
      return true;
    }
    module.state = job.state === 'reverted' ? 'reverted' : job.state === 'cancelled' ? 'cancelled' : 'failed';
    if (job.state !== 'cancelled') a.row.run.failedModule = item.module;
    const error =
      job.error ??
      (job.state === 'cancelled'
        ? null
        : { code: 'TOOL_FAILED', message: `‘${item.module}’ failed on ${job.serverName}`, retryable: false });
    end(a, job.state === 'cancelled' ? 'cancelled' : 'failed', error);
    return false;
  }

  /** The job's end, or null once the core lost it (detached). */
  function waitFor(a: Active, jobId: string): Promise<ServerJob | null> {
    const row = store.serverJobs.get(jobId);
    if (row && FINAL_JOB(row.job.state)) return Promise.resolve(row.job);
    return new Promise((settle) => {
      a.waiter = { jobId, settle };
    });
  }

  async function drive(a: Active): Promise<void> {
    a.driving = true;
    const { run } = a.row;
    const target = { serverId: run.serverId, profile: run.profile, binding: a.row.plan.binding };
    try {
      for (;;) {
        if (closed || !a.driving || isFinal(run)) return;
        if (a.cancelling) return end(a, 'cancelled', null);
        const item = currentItem(a);
        if (item === undefined) return end(a, 'succeeded', null);
        const module = moduleOf(a, item);
        const origin = a.origin;
        if (origin === null) return detach(a, null);
        if (item.state === 'pending') {
          run.currentModule = item.module;
          if (module.state === 'pending') module.state = 'running';
          save(a);
          let started: string;
          try {
            const again = await deps.planner.recheck(target, item, origin);
            if (isFinal(run) || closed) return;
            if (a.cancelling) return end(a, 'cancelled', null);
            if (again.done) {
              for (const other of a.row.plan.items)
                if (other.module === item.module && other.state === 'pending') other.state = 'skipped';
              module.state = module.jobIds.length > 0 ? 'succeeded' : 'skipped';
              save(a);
              continue;
            }
            ({ jobId: started } = await deps.changes.start(again.planned, origin));
          } catch (error) {
            if (!isFinal(run)) stopAt(a, item, error);
            return;
          }
          Object.assign(item, { jobId: started, state: 'started' });
          module.jobIds = [...module.jobIds, started].slice(-PROVISION_RUN_JOB_IDS_MAX);
          jobRuns.set(started, run.provisionId);
          save(a);
          // A cancel that came while the job was starting found no job to cancel: cancel it now (review of #330).
          if (a.cancelling)
            await deps.jobs.cancel(started, origin).catch((error: unknown) => {
              logger.warn('Cancelling a provisioning job failed', {
                provisionId: run.provisionId,
                code: isSuiteError(error) ? error.code : undefined,
              });
            });
        }
        const job = await waitFor(a, item.jobId!);
        a.waiter = null;
        if (isFinal(run) || closed) return;
        if (job === null)
          return detach(a, {
            code: 'CONNECTION_LOST',
            message: 'Lost contact with the Server',
            retryable: true,
          });
        if (!jobEnded(a, item, job)) return;
      }
    } finally {
      a.driving = false;
    }
  }

  /** The run, kept or stored; NOT_FOUND for none. */
  function find(provisionId: string): Active | StoredProvisionRun {
    const found = active.get(provisionId) ?? store.provisionRuns.get(provisionId);
    if (!found) throw suiteError('NOT_FOUND', `Provisioning ${provisionId} not found`);
    return found;
  }

  const finished = (provisionId: string, run: ProvisionRun) =>
    refusal('INVALID_INPUT', 'alreadyFinished', `Provisioning ${provisionId} already ${run.state}`);

  /** Follows a detached run's current job again; when it has ended, records how. Starts nothing. */
  async function follow(a: Active, origin: OriginPort): Promise<void> {
    const item = a.row.plan.items.find((i) => i.state === 'started');
    if (item?.jobId == null) return;
    const job = await deps.jobs.get(item.jobId, origin);
    if (FINAL_JOB(job.state)) {
      if (jobEnded(a, item, job) && !a.driving) settled(a);
    } else if (job.state !== 'detached') {
      moduleOf(a, item).state = job.state === 'waitingGuard' ? 'waitingGuard' : 'running';
      save(a);
    }
  }

  return {
    async apply(planId, hash, origin, signal) {
      const stored = deps.planner.stored(planId);
      if (!stored) throw stale('provision', planId, 'missing');
      const { plan } = stored;
      if (hash !== plan.hash) throw stale('provision', plan.serverName, 'mismatch');
      if (now().getTime() > Date.parse(plan.expiresAt)) {
        deps.planner.take(planId);
        throw stale('provision', plan.serverName, 'expired');
      }
      const bound = (): void => {
        const server = store.servers.get(plan.serverId);
        const binding = server && bindingOf(server);
        if (
          !binding ||
          Object.entries(stored.run.binding).some(
            ([key, value]) => binding[key as keyof ServerBinding] !== value,
          )
        )
          throw stale('provision', plan.serverName, 'mismatch');
        // No login of the machine would be locked out by what the user approves (review of #330).
        refuseLogins(store, server, plan.profile);
        // One run at a time on a machine, from this one, whichever of its records it goes through.
        const busy = [...active.values()].some(({ row }) => {
          const other = store.servers.get(row.run.serverId);
          return row.run.serverId === server.id || (other !== null && isSameMachine(server, other));
        });
        if (busy)
          throw refusal(
            'INVALID_INPUT',
            'provisionRunning',
            `${plan.serverName} is being provisioned already`,
          );
      };
      bound();
      let approvalId: string;
      try {
        ({ approvalId } = await deps.protection.requireApproval(
          {
            applet: 'deploy',
            riskClass: 'provision',
            target: plan.serverName,
            context: plan.context,
            previewHash: plan.hash,
            summary: summaryOf(plan),
            link: provisionLink({ serverId: plan.serverId }),
            atLeast: plan.rung.rung,
          },
          origin,
          signal,
        ));
      } catch (error) {
        // A declined prompt used the preview up: register it again while the plan is valid.
        if (deps.planner.stored(planId) === stored && now().getTime() <= Date.parse(plan.expiresAt))
          deps.planner.register(plan);
        throw error;
      }
      // Each plan applies once, and the prompt may have stayed open while another run started.
      if (deps.planner.take(planId) !== stored) throw stale('provision', plan.serverName, 'missing');
      bound();
      const context = 'projectId' in plan.context ? plan.context : null;
      const row: StoredProvisionRun = {
        run: {
          provisionId: `prov_${randomUUID()}`,
          serverId: plan.serverId,
          serverName: plan.serverName,
          projectId: context?.projectId ?? null,
          environmentKey: context?.environmentKey ?? null,
          state: 'running',
          currentModule: null,
          startedAt: now().toISOString(),
          finishedAt: null,
          failedModule: null,
          profile: structuredClone(plan.profile),
          modules: plan.modules.map((m) => ({
            id: m.id,
            state: m.state === 'apply' ? 'pending' : m.state,
            jobIds: [],
          })),
          error: null,
        },
        plan: {
          hash: plan.hash,
          approvalId,
          context: plan.context,
          rung: plan.rung,
          binding: stored.run.binding,
          items: stored.items.map((item) => ({ ...structuredClone(item), jobId: null, state: 'pending' })),
        },
      };
      const a = track(row, origin);
      save(a);
      recorder.started(structuredClone(row.run), row.plan.rung);
      void drive(a);
      return { provisionId: row.run.provisionId };
    },

    async get(provisionId, origin) {
      const found = find(provisionId);
      if (!('row' in found)) return found.run;
      if (found.row.run.state === 'detached' && !found.driving) await follow(found, origin);
      return structuredClone(found.row.run);
    },

    async resume(provisionId, origin) {
      const found = find(provisionId);
      const run = 'row' in found ? found.row.run : found.run;
      if (!('row' in found) || isFinal(run)) throw finished(provisionId, run);
      if (run.state !== 'detached' || found.driving)
        throw refusal(
          'INVALID_INPUT',
          'notWaiting',
          `Provisioning ${provisionId} is ${run.state}, not detached`,
        );
      found.origin = origin;
      await follow(found, origin);
      if (isFinal(found.row.run)) return structuredClone(found.row.run);
      Object.assign(found.row.run, { state: 'running', error: null });
      save(found);
      void drive(found);
      return structuredClone(found.row.run);
    },

    list({ serverId, cursor, limit }) {
      const page = store.provisionRuns.list(serverId, {
        ...(cursor === undefined ? {} : { after: cursor }),
        limit,
      });
      if (page === null) throw refusal('INVALID_INPUT', 'cursorExpired', 'That cursor is no longer valid');
      const last = page.runs.at(-1);
      return { runs: page.runs, nextCursor: page.more && last !== undefined ? last.provisionId : null };
    },

    async cancel(provisionId, origin) {
      const found = find(provisionId);
      if (!('row' in found)) throw finished(provisionId, found.run);
      found.cancelling = true;
      const item = found.row.plan.items.find((i) => i.state === 'started');
      const job = item?.jobId == null ? null : store.serverJobs.get(item.jobId)?.job;
      if (job && !FINAL_JOB(job.state)) {
        // The job ends `cancelled` (restored after its files), and the run with it.
        await deps.jobs.cancel(job.jobId, origin);
        if (!found.driving) {
          const ended = store.serverJobs.get(job.jobId)?.job;
          if (ended && FINAL_JOB(ended.state)) jobEnded(found, item!, ended);
        }
      }
      if (!found.driving) end(found, 'cancelled', null);
    },

    jobChanged(summary) {
      const provisionId = jobRuns.get(summary.jobId);
      const a = provisionId === undefined ? undefined : active.get(provisionId);
      if (!a || isFinal(a.row.run)) return;
      const item = a.row.plan.items.find((i) => i.jobId === summary.jobId);
      if (!item || item.state !== 'started') return;
      const waiting = a.waiter?.jobId === summary.jobId ? a.waiter : null;
      if (FINAL_JOB(summary.state)) {
        const job = store.serverJobs.get(summary.jobId)?.job;
        if (!job) return;
        if (waiting) waiting.settle(job);
        // A driving loop reads the job's end from the store when it waits for it.
        else if (!a.driving && jobEnded(a, item, job)) settled(a);
        return;
      }
      if (summary.state === 'detached') {
        if (waiting) waiting.settle(null);
        return;
      }
      const state = summary.state === 'waitingGuard' ? 'waitingGuard' : 'running';
      moduleOf(a, item).state = state;
      if (a.driving) a.row.run.state = state;
      save(a);
    },

    owns: (jobId) => jobRuns.has(jobId),

    releaseOrigin(origin) {
      for (const a of active.values()) if (a.origin?.id === origin.id) a.origin = null;
    },

    closeAll() {
      // The jobs go on on the Server; the next core finds the runs detached.
      closed = true;
      for (const a of active.values()) a.waiter?.settle(null);
    },
  };
}
