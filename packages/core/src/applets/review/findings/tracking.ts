import path from 'node:path';

import {
  isSuiteError,
  suiteError,
  type FindingDiffState,
  type FindingTracking,
  type ReviewTarget,
  type RowsDiff,
} from '@suite/contracts';

import type { Logger, JobManager, OriginPort } from '#core/services';
import type { SnapshotsApi } from '#core/snapshots/api';
import type { RowsProgress } from '#core/snapshots/rows/take';
import type { AppStore, ReviewSessionRow } from '#core/store/types';

// Track database changes (capture and snapshot design §14, Q13; WP 14.14a, the reviews of #374 and #390): per session,
// in memory. The target is the branch database of the session's site, through its own connection (a SQLite file's
// saved connection); only SnapshotsApi decides whether it is local. Tracking is on by default when the engine's own
// estimate is 64 MB or smaller. A step focused for the first time takes a rows snapshot as a job (progress, cancel);
// the step left before a finding gets its job cancelled, or its snapshot discarded. Filing a finding takes a second
// snapshot as a job, cancelled with the call, and diffs the two (which deletes both). One snapshot or diff runs at a
// time per session: a new step's snapshot waits for the previous diff. A step's snapshot serves one finding.

const ON_BY_DEFAULT_BYTES = 64 * 1024 * 1024;

type RowsTarget = { connectionId: string; database: string };

interface Step {
  stepId: string;
  state: 'snapshotting' | 'ready' | 'failed';
  progress: number | null;
  jobId: string | null;
  snapshotId: string | null;
  cancel: (() => void) | null;
  /** Settles once the snapshot is taken, failed or abandoned. */
  done: Promise<void>;
  settle(): void;
}

interface SessionTracking {
  /** The target the estimate was read for (`connectionId database`), and what it said. */
  estimated: { key: string; available: boolean; bytes: number | null } | null;
  on: boolean | null;
  step: Step | null;
  /** When each step was first focused (ISO), for the records of a step no capture names. */
  focused: Map<string, string>;
  /** The steps whose snapshot was taken: only a step's first focus takes one. */
  snapped: Set<string>;
  queue: Promise<unknown>;
}

export interface TrackingDeps {
  store: Pick<AppStore, 'sites' | 'connections'>;
  snapshots: Pick<SnapshotsApi, 'estimate' | 'rows' | 'diff' | 'discard'>;
  jobs: Pick<JobManager, 'start' | 'cancel'>;
  /** review.findings.changed, reason `tracking`. */
  changed(sessionId: string): void;
  logger: Pick<Logger, 'warn'>;
  now(): Date;
}

export interface Tracking {
  state(row: ReviewSessionRow, origin: OriginPort, signal: AbortSignal): Promise<FindingTracking>;
  track(
    row: ReviewSessionRow,
    on: boolean,
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<FindingTracking>;
  stepStarted(
    row: ReviewSessionRow,
    stepId: string,
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<FindingTracking>;
  /** When the step was first focused (ISO), or null. */
  focusedAt(sessionId: string, stepId: string): string | null;
  /** The step's diff for a finding: a snapshot now, diffed with the step's; its state when there is none. */
  stepDiff(
    row: ReviewSessionRow,
    stepId: string,
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<{ diff: RowsDiff | null; diffState: FindingDiffState }>;
}

/** The branch database of the session's site, through its own connection; null when it has none. */
export function branchTarget(store: TrackingDeps['store'], target: ReviewTarget): RowsTarget | null {
  if (target.kind !== 'site' || target.siteId === null) return null;
  const db = store.sites.get(target.siteId)?.branch?.database;
  if (!db || db.createdBy !== 'sites') return null;
  if (db.connectionId !== null) return { connectionId: db.connectionId, database: db.name };
  if (db.file === null) return null;
  const file = path.resolve(db.file);
  const saved = store.connections
    .list()
    .find((c) => c.engine === 'sqlite' && c.file !== null && path.resolve(c.file) === file);
  return saved ? { connectionId: saved.id, database: 'main' } : null;
}

const settled = (): Pick<Step, 'done' | 'settle'> => {
  let settle!: () => void;
  const done = new Promise<void>((resolve) => (settle = resolve));
  return { done, settle };
};

export function createTracking(deps: TrackingDeps): Tracking {
  const sessions = new Map<string, SessionTracking>();
  const of = (sessionId: string): SessionTracking => {
    let found = sessions.get(sessionId);
    if (!found)
      sessions.set(
        sessionId,
        (found = {
          estimated: null,
          on: null,
          step: null,
          focused: new Map(),
          snapped: new Set(),
          queue: Promise.resolve(),
        }),
      );
    return found;
  };
  /** Runs `task` once the session's earlier ones are done; one at a time. */
  const serial = <T>(t: SessionTracking, task: () => Promise<T>): Promise<T> => {
    const run = t.queue.then(task, task);
    t.queue = run.catch(() => undefined);
    return run;
  };
  const quietly = (what: string, error: unknown) =>
    deps.logger.warn(what, { code: isSuiteError(error) ? error.code : undefined });

  /** Whether the target can be tracked, and its estimate: read once per target. */
  async function estimate(
    t: SessionTracking,
    target: RowsTarget | null,
    origin: OriginPort,
    signal: AbortSignal,
  ) {
    if (target === null) return { available: false, bytes: null };
    const key = `${target.connectionId} ${target.database}`;
    if (t.estimated?.key === key) return t.estimated;
    let found: SessionTracking['estimated'];
    try {
      found = { key, available: true, bytes: await deps.snapshots.estimate(target, origin, signal) };
    } catch (error) {
      // Not local, or an engine step diffs don't read: not trackable. Anything else (a server down) is asked again.
      const refused =
        isSuiteError(error) && (error.code === 'UNSUPPORTED' || error.data?.['reason'] === 'targetNotLocal');
      if (!refused) return { available: true, bytes: null };
      found = { key, available: false, bytes: null };
    }
    t.estimated = found;
    return found;
  }

  const isOn = (t: SessionTracking, available: boolean, bytes: number | null): boolean =>
    available && (t.on ?? (bytes !== null && bytes <= ON_BY_DEFAULT_BYTES));

  async function state(
    row: ReviewSessionRow,
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<FindingTracking> {
    const t = of(row.id);
    const { available, bytes } = await estimate(t, branchTarget(deps.store, row.target), origin, signal);
    const step = t.step;
    return {
      sessionId: row.id,
      available,
      on: isOn(t, available, bytes),
      estimateBytes: bytes,
      step:
        step === null
          ? null
          : { stepId: step.stepId, state: step.state, progress: step.progress, jobId: step.jobId },
    };
  }

  /**
   * A rows snapshot as a job: its id once taken. `cancel` stops it (the job, and the wait for a job that never ran);
   * `onProgress` gets each table.
   */
  function snapshotJob(
    target: RowsTarget,
    origin: OriginPort,
    onProgress: (progress: RowsProgress) => void,
  ): { jobId: string; snapshot: Promise<string>; cancel: () => void } {
    let resolve!: (snapshotId: string) => void;
    let reject!: (error: unknown) => void;
    const snapshot = new Promise<string>((res, rej) => ((resolve = res), (reject = rej)));
    const info = deps.jobs.start(
      'snapshot',
      { connectionId: target.connectionId, title: 'Snapshot of the step’s database', origin },
      async (job) => {
        try {
          const { snapshotId } = await deps.snapshots.rows(target, origin, job.signal, {
            job,
            onProgress(progress) {
              onProgress(progress);
              job.progress({ processed: progress.rows, total: null, unit: 'rows' });
            },
          });
          resolve(snapshotId);
          return {};
        } catch (error) {
          reject(error);
          throw error;
        }
      },
    );
    return {
      jobId: info.jobId,
      snapshot,
      cancel: () => {
        try {
          deps.jobs.cancel(info.jobId);
        } catch {
          // Finished already.
        }
        reject(suiteError('CANCELLED', 'The snapshot was cancelled'));
      },
    };
  }

  /** A step left: its job cancelled, or its snapshot that no diff will use discarded. */
  function abandon(step: Step): void {
    if (step.state === 'ready' && step.snapshotId !== null)
      void deps.snapshots
        .discard(step.snapshotId)
        .catch((error: unknown) => quietly('Discarding a step snapshot failed', error));
    else step.cancel?.();
    step.settle();
  }

  /** Takes the step's snapshot, in the session's turn; a snapshot finished for a step already left is discarded. */
  function begin(
    row: ReviewSessionRow,
    t: SessionTracking,
    step: Step,
    target: RowsTarget,
    origin: OriginPort,
  ) {
    void serial(t, async () => {
      if (t.step !== step) return;
      const job = snapshotJob(target, origin, (p) => (step.progress = p.of === 0 ? 1 : p.tables / p.of));
      Object.assign(step, { jobId: job.jobId, cancel: job.cancel });
      try {
        const snapshotId = await job.snapshot;
        if (t.step !== step) {
          await deps.snapshots.discard(snapshotId);
          return;
        }
        Object.assign(step, { state: 'ready', progress: 1, snapshotId });
      } catch (error) {
        if (t.step === step) quietly('A step snapshot failed', error);
        step.state = 'failed';
      } finally {
        Object.assign(step, { jobId: null, cancel: null });
        step.settle();
        deps.changed(row.id);
      }
    }).catch((error: unknown) => quietly('Discarding a step snapshot failed', error));
  }

  return {
    state,

    async track(row, on, origin, signal) {
      const t = of(row.id);
      const { available } = await estimate(t, branchTarget(deps.store, row.target), origin, signal);
      if (on && !available)
        throw suiteError('INVALID_INPUT', 'Only a local branch site’s own database can be tracked', {
          data: { reason: 'notTrackable' },
        });
      t.on = on;
      if (!on && t.step !== null) {
        abandon(t.step);
        t.step = null;
      }
      deps.changed(row.id);
      return state(row, origin, signal);
    },

    async stepStarted(row, stepId, origin, signal) {
      const t = of(row.id);
      if (!t.focused.has(stepId)) t.focused.set(stepId, deps.now().toISOString());
      const target = branchTarget(deps.store, row.target);
      const { available, bytes } = await estimate(t, target, origin, signal);
      // Only the first time a step is focused, and only one step's snapshot at a time.
      if (target === null || !isOn(t, available, bytes) || t.snapped.has(stepId))
        return state(row, origin, signal);
      t.snapped.add(stepId);
      const previous = t.step;
      const step: Step = {
        stepId,
        state: 'snapshotting',
        progress: null,
        jobId: null,
        snapshotId: null,
        cancel: null,
        ...settled(),
      };
      t.step = step;
      if (previous !== null) abandon(previous);
      begin(row, t, step, target, origin);
      deps.changed(row.id);
      return state(row, origin, signal);
    },

    focusedAt: (sessionId, stepId) => sessions.get(sessionId)?.focused.get(stepId) ?? null,

    async stepDiff(row, stepId, origin, signal) {
      const t = of(row.id);
      const target = branchTarget(deps.store, row.target);
      const { available, bytes } = await estimate(t, target, origin, signal);
      if (target === null || !available) return { diff: null, diffState: 'noDatabase' };
      const notTracked = { diff: null, diffState: 'notTracked' } as const;
      return serial(t, async () => {
        const step = t.step;
        if (!isOn(t, available, bytes) || step === null || step.stepId !== stepId) return notTracked;
        await step.done;
        if (t.step !== step) return notTracked;
        // The step's snapshot serves this finding.
        t.step = null;
        deps.changed(row.id);
        if (step.state !== 'ready' || step.snapshotId === null) return { diff: null, diffState: 'failed' };
        let after: string | null = null;
        const job = snapshotJob(target, origin, () => undefined);
        signal.addEventListener('abort', job.cancel, { once: true });
        try {
          after = await job.snapshot;
          return { diff: await deps.snapshots.diff(step.snapshotId, after, signal), diffState: 'ready' };
        } catch (error) {
          for (const id of [step.snapshotId, after])
            if (id !== null) await deps.snapshots.discard(id).catch(() => undefined);
          signal.throwIfAborted();
          quietly('A step diff failed', error);
          return { diff: null, diffState: 'failed' };
        } finally {
          signal.removeEventListener('abort', job.cancel);
        }
      });
    },
  };
}
