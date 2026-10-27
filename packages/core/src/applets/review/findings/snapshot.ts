import path from 'node:path';

import { suiteError, type ReviewTarget } from '@suite/contracts';

import type { JobManager, OriginPort } from '#core/services';
import type { SnapshotsApi } from '#core/snapshots/api';
import type { RowsProgress } from '#core/snapshots/rows/take';
import type { AppStore } from '#core/store/types';

// WP 14.14a: what a session's step snapshots read, and a rows snapshot run as a job (tracking.ts).

export type RowsTarget = { connectionId: string; database: string };

/** The branch database of the session's site, through its own connection; null when it has none. */
export function branchTarget(
  store: Pick<AppStore, 'sites' | 'connections'>,
  target: ReviewTarget,
): RowsTarget | null {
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

/**
 * A rows snapshot as a job (progress in rows, jobs.cancel): its id once taken. `cancel` stops it, and the wait for a
 * job that never ran; a snapshot that ends after `cancel` anyway is discarded, so its rows don't wait for the sweep
 * (security review of #393). `onProgress` gets each table.
 */
export function snapshotJob(
  deps: { jobs: Pick<JobManager, 'start' | 'cancel'>; snapshots: Pick<SnapshotsApi, 'rows' | 'discard'> },
  target: RowsTarget,
  origin: OriginPort,
  onProgress: (progress: RowsProgress) => void,
): { jobId: string; snapshot: Promise<string>; cancel: () => void } {
  let resolve!: (snapshotId: string) => void;
  let reject!: (error: unknown) => void;
  const snapshot = new Promise<string>((res, rej) => ((resolve = res), (reject = rej)));
  let cancelled = false;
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
        if (cancelled) await deps.snapshots.discard(snapshotId);
        else resolve(snapshotId);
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
      cancelled = true;
      try {
        deps.jobs.cancel(info.jobId);
      } catch {
        // Finished already.
      }
      reject(suiteError('CANCELLED', 'The snapshot was cancelled'));
    },
  };
}
