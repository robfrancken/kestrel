import { randomBytes, randomUUID } from 'node:crypto';

import {
  DEPLOY_FAILED_TAIL_MAX_BYTES,
  isSuiteError,
  SERVER_JOB_OUTPUT_EVENT_MAX_BYTES,
  suiteError,
  type ServerChangeSet,
  type ServerJob,
  type ServerJobStep,
  type ServerJobStepId,
  type ServerJobSummary,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { EventBus, Logger, OriginPort } from '#core/services';
import { serverJobSummary, UNFINISHED_SERVER_JOB_STATES, type AppStore } from '#core/store/types';
import { errorOf, sleep, TAIL_LINES, updateStep } from '../active';
import { createEventChannel, type ChannelTiming, type EventChannel } from '../channel';
import { refusal } from '../refusals';
import type { DetachedFiles } from '../runner/detached';
import type { OutputEvent } from '../runner/stream';
import { readLog } from '../server';
import { tailUtf8 } from '../text';
import type { ServerLogin } from '#core/servers/service';
import { extraLogins, GUARD_RETRY_MS, openEveryLogin, proveReachable } from './guard';
import { createJobRecorder, emailOf, endState, jobError, maskSecrets, newJob, withoutEmail } from './records';
import {
  checkRunDir,
  isJobStep,
  JOB_CANCEL_GRACE_MS,
  jobFiles,
  jobRunDir,
  type JobEvent,
  type JobHandle,
  type JobOutcome,
  type JobRunner,
} from './protocol';

// Server change jobs (deploy Phase 2 plan §2 choices 6–8, §3.1; DEPLOY-22): the change-set engine starts one per
// applied change set, and the core follows its script on the Server into the job's record, the windows
// (deploy.job.changed to all, steps and output to the window that applied it and those that watch it) and, at its
// end, the timeline and a notification. A dropped connection re-attaches at the byte offset with backoff; a job the
// core lost (a restart, a Server it can't reach) is `detached` until deploy.jobs.get re-attaches it. Logs carry job
// ids, step ids, states and error codes, never output. A firewall job waiting in its `guard` step is `waitingGuard`
// while the core proves, from new connections only, that this machine still reaches the Server (jobs/guard.ts); a
// re-attach replays its log and proves again.

export interface JobStart {
  changeSet: ServerChangeSet;
  /** The SSH user's home from the probe: the job's run folder is `<home>/.<exe>/jobs/<jobId>`. */
  home: string;
  /** Builds the job's script (changes/script.ts) for its id, marker and files: its text and the steps it runs. */
  build(job: { jobId: string; marker: string; files: DetachedFiles }): {
    text: string;
    steps: readonly ServerJobStepId[];
  };
  /** Called once the job succeeded, by this core, through a re-attach too; a core that restarted since never calls it. */
  succeeded?: () => void;
}

export interface ServerJobs {
  /** Uploads the job's script, starts it on the Server and answers once it runs. */
  start(input: JobStart, origin: OriginPort, signal?: AbortSignal): Promise<{ jobId: string }>;
  list(params: { serverId: string; cursor?: string; limit: number }): {
    jobs: ServerJobSummary[];
    nextCursor: string | null;
  };
  /** The job; a detached one re-attaches first. */
  get(jobId: string, origin: OriginPort): Promise<ServerJob>;
  watch(jobId: string, origin: OriginPort, on: boolean): void;
  /** INVALID_INPUT `alreadyFinished` for a finished job. */
  cancel(jobId: string, origin: OriginPort): Promise<void>;
  log(
    jobId: string,
    offset: number,
    origin: OriginPort,
  ): Promise<{ text: string; nextOffset: number; complete: boolean }>;
  releaseOrigin(origin: OriginPort): void;
  closeAll(): void;
  /**
   * Calls `listener` once with the job as it ended (monitor applet design §4.9: how an update, reboot or restart went),
   * after the caller's turn for a job that already has; a detached job's once a re-attach follows it to its end.
   * NOT_FOUND for a job the core doesn't know. Answers how to stop listening.
   */
  onEnd(jobId: string, listener: (job: ServerJob) => void): () => void;
}

export interface ServerJobsDeps {
  store: AppStore;
  events: EventBus;
  logger: Logger;
  record: ReturnType<typeof createJobRecorder>;
  /** A connected session to the Server, or as another of its users by key (an sshd guard's proof); the caller closes it. */
  open(serverId: string, origin: OriginPort, signal?: AbortSignal, login?: ServerLogin): Promise<SshSession>;
  runner: JobRunner;
  now?: () => Date;
  timing?: ChannelTiming;
  /** The waits between reconnecting after a dropped connection; past the last one the job is detached. */
  reconnectMs?: readonly number[];
  /** How long the core follows a job before it cancels it: the script's own 30-minute watchdog, and some grace. */
  timeoutMs?: number;
  /** How often a guarded job (the firewall's, sshd's) tries a new connection. */
  guardRetryMs?: number;
}

const RECONNECT_MS = [1000, 2000, 4000, 8000, 16000, 30000];
const TIMEOUT_MS = 32 * 60 * 1000;
/** How long deploy.jobs.cancel waits for the job to end after the runner's cancel (which waits for its trap). */
const CANCEL_WAIT_MS = JOB_CANCEL_GRACE_MS + 30_000;
/** How long past a firewall job's revert the core keeps trying: the revert puts the rules back, then the job ends. */
const REVERT_GRACE_MS = 60_000;

/** A job this core is following. */
interface ActiveJob {
  job: ServerJob;
  runDir: string;
  /** The window that applied it, while it is open. */
  origin: OriginPort | null;
  channel: EventChannel<ServerJobStep>;
  session: Promise<SshSession> | null;
  handle: JobHandle | null;
  /** Cancelled while no handle followed it: the next one is cancelled at once. */
  stopping: boolean;
  /** The Let's Encrypt email the change set carried, in memory only: output loses it before the windows and tails. */
  email: string | null;
  /** False once a TLS issue was re-attached, whose email this core no longer knows: it keeps no failed tail. */
  keepTail: boolean;
  /** When the core gives up following and cancels it: its start plus the time limit, the same after a re-attach. */
  deadline: number;
  /** Each running step's output so far: a failed step's tail. */
  tails: Map<ServerJobStepId, string>;
  /** A firewall job's timed revert, from its `guard` event. */
  guard: { pid: number; seconds: number } | null;
  /** While it waits for its guard: the last moment a new connection is worth trying (this machine's clock). */
  guardUntil: number;
  proving: boolean;
  timer: NodeJS.Timeout | null;
  /** The core is closing: nothing more is followed or sent. */
  closed: boolean;
  done: Promise<void>;
  settle: () => void;
}

const isFinal = (job: Pick<ServerJob, 'state'>): boolean => !UNFINISHED_SERVER_JOB_STATES.includes(job.state);

export function createServerJobs(deps: ServerJobsDeps): ServerJobs {
  const { store, events, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const reconnectMs = deps.reconnectMs ?? RECONNECT_MS;
  const timeoutMs = deps.timeoutMs ?? TIMEOUT_MS;
  const active = new Map<string, ActiveJob>();
  const attaching = new Map<string, Promise<ActiveJob>>();
  /** What each job this core started calls once it succeeded (JobStart.succeeded), by job id, past a detach too. */
  const onSuccess = new Map<string, () => void>();
  /** Who hears how each job ended (onEnd), by job id. */
  const onEnded = new Map<string, Set<(job: ServerJob) => void>>();

  // A core that restarted lost every job it was following: deploy.jobs.get re-attaches them.
  for (const stored of store.serverJobs.unfinished())
    store.serverJobs.put({ ...stored, job: { ...stored.job, state: 'detached' } });

  function createActive(
    job: ServerJob,
    runDir: string,
    origin: OriginPort | null,
    known: Pick<ActiveJob, 'email' | 'keepTail' | 'deadline'>,
  ): ActiveJob {
    let settle = (): void => undefined;
    const done = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const { jobId } = job;
    const a: ActiveJob = {
      job,
      runDir,
      origin,
      channel: createEventChannel<ServerJobStep>({
        origin,
        outputMaxBytes: SERVER_JOB_OUTPUT_EVENT_MAX_BYTES,
        send: {
          changed: () => events.broadcast('deploy.job.changed', { job: serverJobSummary(a.job) }),
          step: (to, step) => events.toOrigin(to, 'deploy.job.step', { jobId, step: { ...step } }),
          output: (to, stepId, text) => events.toOrigin(to, 'deploy.job.output', { jobId, stepId, text }),
        },
        ...(deps.timing ? { timing: deps.timing } : {}),
      }),
      session: null,
      handle: null,
      stopping: false,
      ...known,
      tails: new Map(),
      guard: null,
      guardUntil: 0,
      proving: false,
      timer: null,
      closed: false,
      done,
      settle,
    };
    return a;
  }

  function persist(a: ActiveJob): void {
    try {
      store.serverJobs.put({ job: structuredClone(a.job), runDir: a.runDir });
    } catch (error) {
      // The Server's record may have gone meanwhile; the job goes on on the Server.
      logger.warn('Saving a server job failed', {
        jobId: a.job.jobId,
        error: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  function prune(serverId: string): void {
    try {
      store.serverJobs.prune(serverId, store.settings.get()['deploy.historyLimit']);
    } catch (error) {
      logger.warn('Pruning server jobs failed', {
        error: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  // ── Sessions and following ────────────────────────────────────────────────────────────────────────────────────

  const session = (a: ActiveJob, origin: OriginPort, signal?: AbortSignal): Promise<SshSession> => {
    a.session ??= deps.open(a.job.serverId, origin, signal).catch((error: unknown) => {
      a.session = null;
      throw error;
    });
    return a.session;
  };

  const closeSession = (a: ActiveJob): void => {
    const opened = a.session;
    a.session = null;
    void opened?.then((s) => s.close()).catch(() => undefined);
  };

  const clearTimer = (a: ActiveJob): void => {
    if (a.timer) clearTimeout(a.timer);
    a.timer = null;
  };

  function follow(a: ActiveJob, handle: JobHandle): void {
    a.handle = handle;
    if (a.stopping) void handle.cancel().catch(() => undefined);
    clearTimer(a);
    a.timer = setTimeout(
      () => {
        logger.warn('A server job ran past its time limit', { jobId: a.job.jobId });
        void handle
          .cancel()
          .catch(() => undefined)
          .finally(() =>
            finish(a, {
              result: 'timeout',
              failedStep: null,
              exitCode: null,
              reverted: false,
              reason: null,
              revert: null,
            }),
          );
      },
      Math.max(0, a.deadline - now().getTime()),
    );
    a.timer.unref?.();
    void (async () => {
      try {
        for await (const event of handle.events) {
          if (a.closed || a.handle !== handle) return;
          if (event.type === 'job') {
            a.handle = null;
            finish(a, event.outcome);
            return;
          }
          apply(a, event);
        }
        throw suiteError('CONNECTION_LOST', 'The job’s log ended without its outcome', { retryable: true });
      } catch (error) {
        if (a.closed || a.handle !== handle) return;
        a.handle = null;
        clearTimer(a);
        await reconnect(a, handle.offset(), error);
      }
    })();
  }

  /** Applies a step, guard or output event (each is idempotent, so a re-attach can replay a log from byte 0). */
  function apply(a: ActiveJob, event: Exclude<JobEvent, { type: 'job' }> | OutputEvent): void {
    if (event.type === 'guard') {
      a.guard = { pid: event.pid, seconds: event.seconds };
      a.job.guardDeadline = new Date(event.deadline * 1000).toISOString();
      persist(a);
      return;
    }
    if (event.type === 'output') {
      const stepId = isJobStep(event.stepId) ? event.stepId : null;
      const text = maskSecrets(withoutEmail(event.text, a.email));
      a.channel.output(stepId, text);
      const tail = stepId === null ? undefined : a.tails.get(stepId);
      if (stepId !== null && tail !== undefined)
        a.tails.set(stepId, tailUtf8(tail + text, DEPLOY_FAILED_TAIL_MAX_BYTES, TAIL_LINES));
      return;
    }
    const { steps } = a.job;
    let step = steps.find((s) => s.id === event.id);
    if (!step) {
      // A step the plan didn't list (`revert`, after a failure or a cancel): before `unlock`, which always runs last.
      step = { id: event.id, state: 'pending', startedAt: null, durationMs: null, exitCode: null };
      const unlock = steps.findIndex((s) => s.id === 'unlock');
      steps.splice(unlock === -1 ? steps.length : unlock, 0, step);
    }
    updateStep(step, event, a.tails);
    if (step.id === 'guard') {
      if (event.state === 'running') waitForGuard(a);
      else if (a.job.state === 'waitingGuard') {
        a.job.state = 'running';
        a.channel.changed();
      }
    }
    a.channel.step(step);
    persist(a);
  }

  /** The waits between reconnects: past a firewall change that dropped the connection, until its revert is done. */
  function* reconnectWaits(a: ActiveJob): Generator<number> {
    yield* reconnectMs;
    while (a.job.state === 'waitingGuard' && now().getTime() < a.guardUntil + REVERT_GRACE_MS)
      yield deps.guardRetryMs ?? GUARD_RETRY_MS;
  }

  /**
   * A guarded job (ufw argv run, or sshd reloaded) waits for its guard: the core tries new connections from the window
   * that applied it until one confirms the change, the job ends, or its revert has fired. An sshd change is confirmed
   * only once every login that stays got through (openEveryLogin). Without that window, the revert puts it back.
   */
  function waitForGuard(a: ActiveJob): void {
    const { job, guard } = a;
    job.state = 'waitingGuard';
    a.channel.changed();
    if (guard === null || a.proving) return;
    const origin = a.origin;
    if (origin === null) {
      logger.warn('No window is open to prove a guarded change from: its timed revert puts it back', {
        jobId: job.jobId,
      });
      return;
    }
    a.proving = true;
    a.guardUntil = now().getTime() + guard.seconds * 1000;
    void proveReachable({
      open: () =>
        openEveryLogin(
          (login) => deps.open(job.serverId, origin, undefined, login),
          extraLogins(job.changeSet.request),
        ),
      runDir: a.runDir,
      pid: guard.pid,
      stopped: () => a.closed || a.job.state !== 'waitingGuard',
      until: a.guardUntil,
      now: () => now().getTime(),
      ...(deps.guardRetryMs === undefined ? {} : { retryMs: deps.guardRetryMs }),
    }).then((proof) => {
      a.proving = false;
      logger.info('Guard', { jobId: job.jobId, proof });
    });
  }

  async function reconnect(a: ActiveJob, offset: number, error: unknown): Promise<void> {
    logger.info('Lost the connection to a server job', {
      jobId: a.job.jobId,
      code: isSuiteError(error) ? error.code : undefined,
    });
    closeSession(a);
    for (const wait of reconnectWaits(a)) {
      await sleep(wait);
      if (a.closed || isFinal(a.job)) return;
      const origin = a.origin;
      if (origin === null) break;
      try {
        follow(
          a,
          await deps.runner.attach({
            session: await session(a, origin),
            runDir: a.runDir,
            fromOffset: offset,
          }),
        );
        return;
      } catch {
        closeSession(a);
      }
    }
    detach(a, error);
  }

  /** The core lost the job: deploy.jobs.get re-attaches it. */
  function detach(a: ActiveJob, error: unknown): void {
    clearTimer(a);
    a.job.state = 'detached';
    a.job.error = isSuiteError(error)
      ? errorOf(error)
      : { code: 'CONNECTION_LOST', message: 'Lost contact with the Server', retryable: true };
    persist(a);
    a.channel.changed();
    a.channel.flush();
    active.delete(a.job.jobId);
    closeSession(a);
    a.settle();
  }

  function finish(a: ActiveJob, outcome: JobOutcome): void {
    const { job } = a;
    if (isFinal(job)) return;
    clearTimer(a);
    const state = endState(outcome);
    for (const step of job.steps) {
      if (step.state !== 'running' && step.state !== 'pending') continue;
      step.state =
        step.id === outcome.failedStep ? 'failed' : state === 'cancelled' ? 'cancelled' : 'skipped';
      a.channel.step(step);
    }
    const tail = outcome.failedStep === null ? '' : (a.tails.get(outcome.failedStep) ?? '');
    Object.assign(job, {
      state,
      finishedAt: now().toISOString(),
      failedStep: outcome.failedStep,
      reverted: outcome.reverted,
      error: jobError(job, outcome),
      failedTail:
        !a.keepTail || tail === '' ? null : tailUtf8(tail, DEPLOY_FAILED_TAIL_MAX_BYTES, TAIL_LINES),
      guardDeadline: null,
    });
    active.delete(job.jobId);
    persist(a);
    prune(job.serverId);
    const succeeded = onSuccess.get(job.jobId);
    onSuccess.delete(job.jobId);
    if (state === 'succeeded')
      try {
        succeeded?.();
      } catch (error) {
        logger.warn('A server job’s success hook failed', {
          jobId: job.jobId,
          error: error instanceof Error ? error.name : typeof error,
        });
      }
    deps.record(job);
    const listeners = onEnded.get(job.jobId) ?? [];
    onEnded.delete(job.jobId);
    for (const listener of listeners)
      try {
        listener(structuredClone(job));
      } catch (error) {
        logger.warn('A server job’s end listener failed', {
          jobId: job.jobId,
          error: error instanceof Error ? error.name : typeof error,
        });
      }
    a.channel.changed();
    a.channel.flush();
    closeSession(a);
    a.settle();
    logger.info('Server job finished', {
      jobId: job.jobId,
      area: job.area,
      state,
      failedStep: job.failedStep,
      code: job.error?.code,
    });
  }

  // ── Finding jobs ──────────────────────────────────────────────────────────────────────────────────────────────

  const notFound = (jobId: string) => suiteError('NOT_FOUND', `Job ${jobId} not found`);

  /** Follows a detached job again, its log from byte 0. */
  function reattach(jobId: string, runDir: string, job: ServerJob, origin: OriginPort): Promise<ActiveJob> {
    let pending = attaching.get(jobId);
    if (pending) return pending;
    pending = (async () => {
      const started = Date.parse(job.startedAt);
      const a = createActive({ ...structuredClone(job), state: 'running', error: null }, runDir, origin, {
        email: null,
        keepTail: !(job.area === 'tls' && job.action === 'issue'),
        deadline: (Number.isFinite(started) ? started : now().getTime()) + timeoutMs,
      });
      let handle: JobHandle;
      try {
        handle = await deps.runner.attach({ session: await session(a, origin), runDir, fromOffset: 0 });
      } catch (error) {
        closeSession(a);
        throw error;
      }
      active.set(jobId, a);
      persist(a);
      a.channel.changed();
      follow(a, handle);
      return a;
    })().finally(() => attaching.delete(jobId));
    attaching.set(jobId, pending);
    return pending;
  }

  /** The active job, re-attaching a detached one; NOT_FOUND for none, `alreadyFinished` for a finished one. */
  async function activeJob(jobId: string, origin: OriginPort): Promise<ActiveJob> {
    const found = active.get(jobId);
    if (found) return found;
    const row = store.serverJobs.get(jobId);
    if (!row) throw notFound(jobId);
    if (row.job.state !== 'detached')
      throw refusal('INVALID_INPUT', 'alreadyFinished', `Job ${jobId} has already finished`);
    return reattach(jobId, row.runDir, row.job, origin);
  }

  return {
    async start(input, origin, signal) {
      const jobId = `job_${randomUUID()}`;
      const marker = randomBytes(16).toString('hex');
      const runDir = jobRunDir(input.home, jobId);
      const { text, steps } = input.build({ jobId, marker, files: jobFiles(runDir) });
      const at = now();
      const a = createActive(newJob(input.changeSet, jobId, steps, at.toISOString()), runDir, origin, {
        email: emailOf(input.changeSet),
        keepTail: true,
        deadline: at.getTime() + timeoutMs,
      });
      active.set(jobId, a);
      let handle: JobHandle;
      try {
        handle = await deps.runner.start({
          session: await session(a, origin, signal),
          runDir,
          marker,
          text,
          ...(signal === undefined ? {} : { signal }),
        });
      } catch (error) {
        active.delete(jobId);
        closeSession(a);
        throw error;
      }
      persist(a);
      prune(a.job.serverId);
      if (input.succeeded) onSuccess.set(jobId, input.succeeded);
      a.channel.changed();
      follow(a, handle);
      return { jobId };
    },

    list({ serverId, cursor, limit }) {
      const page = store.serverJobs.list(serverId, {
        ...(cursor === undefined ? {} : { after: cursor }),
        limit,
      });
      if (page === null) throw refusal('INVALID_INPUT', 'cursorExpired', 'That cursor is no longer valid');
      const last = page.jobs.at(-1);
      return { jobs: page.jobs, nextCursor: page.more && last !== undefined ? last.jobId : null };
    },

    async get(jobId, origin) {
      const found = active.get(jobId);
      if (found) return structuredClone(found.job);
      const row = store.serverJobs.get(jobId);
      if (!row) throw notFound(jobId);
      if (row.job.state !== 'detached') return row.job;
      try {
        return structuredClone((await reattach(jobId, row.runDir, row.job, origin)).job);
      } catch (error) {
        const job: ServerJob = { ...row.job, error: errorOf(error) };
        store.serverJobs.put({ ...row, job });
        return job;
      }
    },

    watch(jobId, origin, on) {
      const found = active.get(jobId);
      if (!found) {
        if (!store.serverJobs.get(jobId)) throw notFound(jobId);
        return;
      }
      if (on) found.channel.watch(origin);
      else found.channel.unwatch(origin.id);
    },

    async cancel(jobId, origin) {
      const a = await activeJob(jobId, origin);
      a.stopping = true;
      if (a.handle) await a.handle.cancel();
      await Promise.race([a.done, sleep(CANCEL_WAIT_MS)]);
    },

    async log(jobId, offset, origin) {
      const found = active.get(jobId);
      const row = found ? { job: found.job, runDir: found.runDir } : store.serverJobs.get(jobId);
      if (!row) throw notFound(jobId);
      checkRunDir(row.runDir);
      const s = await deps.open(row.job.serverId, origin);
      try {
        const chunk = await readLog(s, row.runDir, offset, isFinal(row.job));
        // As the job's output is (review of #293): the Server's log may quote the email, and an older job's names it.
        return { ...chunk, text: maskSecrets(withoutEmail(chunk.text, found?.email ?? null)) };
      } finally {
        await s.close();
      }
    },

    onEnd(jobId, listener) {
      const job = active.get(jobId)?.job ?? store.serverJobs.get(jobId)?.job;
      if (!job) throw notFound(jobId);
      if (isFinal(job)) {
        const ended = structuredClone(job);
        queueMicrotask(() => listener(ended));
        return () => undefined;
      }
      const listeners = onEnded.get(jobId) ?? new Set();
      listeners.add(listener);
      onEnded.set(jobId, listeners);
      return () => {
        listeners.delete(listener);
      };
    },

    releaseOrigin(origin) {
      for (const a of active.values()) {
        a.channel.release(origin.id);
        if (a.origin?.id === origin.id) a.origin = null;
      }
    },

    closeAll() {
      // The jobs go on on the Server; the next core finds them detached.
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
