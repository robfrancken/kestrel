import { randomUUID } from 'node:crypto';

import {
  suiteError,
  isSuiteError,
  toSuiteError,
  type SuiteError,
  type JobInfo,
  type JobKind,
} from '@suite/contracts';

import type { NotificationsService } from '../notifications/service';
import type { CoreServices, JobHandle, JobManager, OriginPort } from '../services';
import type { AppStore } from '../store/types';
import { createThrottle, type Throttle } from './throttle';

// The job manager (spec 01 §4.9, 02 §6.3): each job runs on its own `job:<id>` session, reports progress at most 4
// times per second and finishes exactly once; cancel aborts its signal, and the job's code closes what it holds.

export type JobManagerDeps = Pick<CoreServices, 'connections' | 'events' | 'logger'> & {
  /** Where finished long jobs are announced (suite principles §7); none in tests that don't need it. */
  notifications?: Pick<NotificationsService, 'post'>;
  /** Where a notification finds the name and database of the job's connection; none leaves them out. */
  store?: Pick<AppStore, 'connections'>;
};

export interface JobManagerOptions {
  /** Minimum gap between job.progress events; default 250 ms (4 per second). */
  progressIntervalMs?: number;
  /** How long a cancelled job may take to stop before it is reported cancelled anyway; default 1,500 ms. */
  cancelGraceMs?: number;
  /** Finished jobs kept for jobs.list; default 100. */
  keepFinished?: number;
  /** Test seam: the clock that times jobs, in ms. */
  now?: () => number;
}

/** Jobs of other kinds notify only when they ran at least this long. Backup and restore always do. */
export const NOTIFY_AFTER_MS = 10_000;
const ALWAYS_NOTIFY: ReadonlySet<JobKind> = new Set(['backup', 'restore']);

export const jobSessionKey = (jobId: string): `job:${string}` => `job:${jobId}`;

type Outcome =
  | { status: 'ok'; summary: string | null; outputPath: string | null }
  | { status: 'error'; error: SuiteError }
  | { status: 'cancelled' };

interface Job {
  info: JobInfo;
  startedMs: number;
  origin: OriginPort;
  controller: AbortController;
  throttle: Throttle<{ message?: string }>;
  done: boolean;
}

export function createJobManager(deps: JobManagerDeps, options: JobManagerOptions = {}): JobManager {
  const { connections, events, logger } = deps;
  const interval = options.progressIntervalMs ?? 250;
  const grace = options.cancelGraceMs ?? 1500;
  const keep = options.keepFinished ?? 100;
  const now = options.now ?? Date.now;
  const jobs = new Map<string, Job>();

  /**
   * The connection's display name and database, as its body opens with: names the user gave, never its host, user or
   * file. Null once the connection is gone.
   */
  function subjectOf(connectionId: string): string | null {
    const config = deps.store?.connections.get(connectionId);
    if (!config) return null;
    return config.database === null ? config.name : `${config.name} · ${config.database}`;
  }

  /** Announces a finished or failed long job. Its title and messages are secret-free; a failure here only logs. */
  function notify(job: Job, outcome: Outcome): void {
    const { notifications } = deps;
    if (!notifications || outcome.status === 'cancelled') return;
    if (!ALWAYS_NOTIFY.has(job.info.kind) && now() - job.startedMs < NOTIFY_AFTER_MS) return;
    const ok = outcome.status === 'ok';
    try {
      // The renderer takes a database notification with no link to be one of these (notifications.ts,
      // `jobNotification`) and skips its toast, since the jobs feature already shows one. A change to `applet` or
      // `link` here needs that check changed too.
      notifications.post({
        applet: 'database',
        level: ok ? 'success' : 'error',
        title: `${job.info.title} ${ok ? 'finished' : 'failed'}`,
        body: [subjectOf(job.info.connectionId), ok ? outcome.summary : outcome.error.message]
          .filter((part) => part !== null && part !== '')
          .join(' · '),
        link: null,
        projectId: null,
        environmentKey: null,
      });
    } catch (error) {
      logger.warn('Posting a job notification failed', {
        jobId: job.info.jobId,
        code: isSuiteError(error) ? error.code : undefined,
      });
    }
  }

  function prune(): void {
    const finished = [...jobs.values()].filter((j) => j.done);
    for (const job of finished.slice(0, Math.max(0, finished.length - keep))) jobs.delete(job.info.jobId);
  }

  function finish(job: Job, outcome: Outcome): void {
    if (job.done) return;
    job.done = true;
    job.throttle.flush();
    job.info.status = outcome.status;
    const { jobId, connectionId } = job.info;
    connections
      .closeSession(connectionId, jobSessionKey(jobId), outcome.status === 'ok' ? 'commit' : 'rollback')
      .catch((error: unknown) =>
        logger.warn('Closing a job session failed', {
          jobId,
          code: isSuiteError(error) ? error.code : undefined,
        }),
      )
      .finally(() => {
        events.toOrigin(job.origin, 'job.finished', {
          jobId,
          status: outcome.status,
          error: outcome.status === 'error' ? outcome.error : null,
          summary: outcome.status === 'ok' ? outcome.summary : null,
          outputPath: outcome.status === 'ok' ? outcome.outputPath : null,
        });
        logger.info('Job finished', { jobId, kind: job.info.kind, status: outcome.status });
        notify(job, outcome);
        prune();
      });
  }

  return {
    start(kind: JobKind, meta, run) {
      const jobId = randomUUID();
      const info: JobInfo = {
        jobId,
        kind,
        connectionId: meta.connectionId,
        title: meta.title,
        startedAt: new Date().toISOString(),
        status: 'running',
        processed: 0,
        total: null,
        unit:
          kind === 'runSqlFile' ? 'statements' : kind === 'backup' || kind === 'restore' ? 'bytes' : 'rows',
      };
      const job: Job = {
        info,
        startedMs: now(),
        origin: meta.origin,
        controller: new AbortController(),
        done: false,
        throttle: createThrottle(interval, ({ message }) =>
          events.toOrigin(meta.origin, 'job.progress', {
            jobId,
            processed: info.processed,
            total: info.total,
            unit: info.unit,
            ...(message === undefined ? {} : { message }),
          }),
        ),
      };
      jobs.set(jobId, job);
      logger.info('Job started', { jobId, kind, connectionId: meta.connectionId });

      const handle: JobHandle = {
        jobId,
        signal: job.controller.signal,
        progress(p) {
          if (job.done) return;
          info.processed = p.processed;
          if (p.total !== undefined) info.total = p.total;
          info.unit = p.unit;
          job.throttle.push(p.message === undefined ? {} : { message: p.message });
        },
      };

      // Run on a later tick, so the caller has the JobInfo before any event about it.
      void Promise.resolve()
        .then(() => {
          if (job.controller.signal.aborted) throw suiteError('CANCELLED', 'The job was cancelled');
          return run(handle);
        })
        .then(
          (result) =>
            job.controller.signal.aborted
              ? finish(job, { status: 'cancelled' })
              : finish(job, {
                  status: 'ok',
                  summary: result.summary ?? null,
                  outputPath: result.outputPath ?? null,
                }),
          (error: unknown) => {
            if (job.controller.signal.aborted) return finish(job, { status: 'cancelled' });
            if (!isSuiteError(error))
              logger.error('A job threw a non-SuiteError', {
                jobId,
                name: error instanceof Error ? error.name : typeof error,
              });
            finish(job, { status: 'error', error: toSuiteError(error) });
          },
        );
      return { ...info };
    },

    list: () => [...jobs.values()].map((j) => ({ ...j.info })),

    cancel(jobId) {
      const job = jobs.get(jobId);
      if (!job) throw suiteError('NOT_FOUND', `Job ${jobId} not found`);
      if (job.done || job.controller.signal.aborted) return;
      job.controller.abort(suiteError('CANCELLED', 'The job was cancelled'));
      setTimeout(() => finish(job, { status: 'cancelled' }), grace).unref();
    },
  };
}
