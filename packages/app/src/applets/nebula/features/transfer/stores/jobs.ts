import type { EventPayload, SuiteError, JobInfo } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { defineStore } from 'pinia';
import { computed, shallowRef } from 'vue';

// The jobs this window knows about (spec 02 §2.11): listed by the core, started from a dialog, and kept current by
// `job.progress` and `job.finished`. Finished jobs stay listed (newest first) so their outcome and log can be read.

export interface JobEntry extends JobInfo {
  /** The core's latest progress line. */
  message: string | null;
  error: SuiteError | null;
  /** The finish summary; for SQL files, the first errors. */
  summary: string | null;
  outputPath: string | null;
  /** job.finished arrived (it comes once; a job listed as finished may still be waiting for it). */
  reported: boolean;
}

const KEEP_FINISHED = 50;

const entryOf = (info: JobInfo): JobEntry => ({
  ...info,
  message: null,
  error: null,
  summary: null,
  outputPath: null,
  reported: false,
});

export const useJobsStore = defineStore('transfer.jobs', () => {
  const jobs = shallowRef<JobEntry[]>([]);
  const running = computed(() => jobs.value.filter((j) => j.status === 'running'));

  function patch(jobId: string, change: Partial<JobEntry>): JobEntry | null {
    const current = jobs.value.find((j) => j.jobId === jobId);
    if (!current) return null;
    const next = { ...current, ...change };
    jobs.value = jobs.value.map((j) => (j.jobId === jobId ? next : j));
    return next;
  }

  function upsert(info: JobInfo): void {
    // A finished job's status came from job.finished; a slower jobs.list must not set it back to running.
    const current = jobs.value.find((j) => j.jobId === info.jobId);
    if (current) {
      if (current.status === 'running') patch(info.jobId, info);
      return;
    }
    const finished = jobs.value.filter((j) => j.status !== 'running');
    const kept =
      finished.length >= KEEP_FINISHED ? jobs.value.filter((j) => j !== finished.at(-1)) : jobs.value;
    jobs.value = [entryOf(info), ...kept].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  /** Reloads the list from the core, keeping jobs it no longer reports. */
  async function refresh(core: CoreClient): Promise<void> {
    for (const info of await core.jobs.list()) upsert(info);
  }

  /** A dialog started a job: show it at once. */
  async function started(core: CoreClient): Promise<void> {
    await refresh(core);
  }

  function progressed(event: EventPayload<'job.progress'>): boolean {
    const current = jobs.value.find((j) => j.jobId === event.jobId);
    if (current?.status !== 'running') return current !== undefined;
    patch(event.jobId, {
      processed: event.processed,
      total: event.total,
      unit: event.unit,
      message: event.message ?? null,
    });
    return true;
  }

  /** Records the outcome; returns the finished entry, or null for a job this window never listed. */
  function finished(event: EventPayload<'job.finished'>): JobEntry | null {
    const current = jobs.value.find((j) => j.jobId === event.jobId);
    if (!current || current.reported) return null;
    return patch(event.jobId, {
      reported: true,
      status: event.status,
      error: event.error,
      summary: event.summary,
      outputPath: event.outputPath,
      ...(event.status === 'ok' && current.total !== null ? { processed: current.total } : {}),
    });
  }

  function clearFinished(): void {
    jobs.value = jobs.value.filter((j) => j.status === 'running');
  }

  return { jobs, running, upsert, refresh, started, progressed, finished, clearFinished };
});
