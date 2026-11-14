import type { ServerJob, ServerJobStep, ServerJobSummary } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { attempt, servers } from '../composables/context';

// The Server page's Activity (deploy Phase 2 plan §3.1, §5.6): the Server's jobs from every Project, newest first, kept
// current by deploy.job.changed; and the job on screen, read with deploy.jobs.get (which re-attaches a detached job),
// its log from the Server, then its step and output events, which deploy.jobs.watch routes to this window. Output
// that arrives while the log is read is already in it: requests and events share one ordered channel.

const PAGE = 50;
const LOG_PAGES_MAX = 32;
/** The newest output shown; the whole log stays on the Server. */
export const JOB_LOG_MAX_CHARS = 512 * 1024;

const capped = (text: string): string =>
  text.length > JOB_LOG_MAX_CHARS ? text.slice(text.length - JOB_LOG_MAX_CHARS) : text;

export const useJobsStore = defineStore('deploy.server.jobs', () => {
  const serverId = shallowRef<string | null>(null);
  const jobs = shallowRef<ServerJobSummary[]>([]);
  const nextCursor = shallowRef<string | null>(null);
  const loading = shallowRef(false);

  const jobId = shallowRef<string | null>(null);
  const job = shallowRef<ServerJob | null>(null);
  const log = shallowRef('');
  /** The log has been read from the Server: output events append from here. */
  const following = shallowRef(false);
  /** Polite, for step changes only. */
  const announcement = shallowRef('');

  const isShown = (id: string): boolean => jobId.value === id;

  async function fetchPage(id: string, cursor?: string): Promise<void> {
    loading.value = true;
    const page = await attempt('deploy.job.error.list', () =>
      servers().core.deploy.jobs.list({ serverId: id, limit: PAGE, ...(cursor ? { cursor } : {}) }),
    );
    if (serverId.value !== id) return;
    loading.value = false;
    if (!page) return;
    const known = new Set(jobs.value.map((j) => j.jobId));
    jobs.value = [...jobs.value, ...page.jobs.filter((j) => !known.has(j.jobId))];
    nextCursor.value = page.nextCursor;
  }

  /** The Server's first page of jobs. */
  async function load(id: string): Promise<void> {
    serverId.value = id;
    jobs.value = [];
    nextCursor.value = null;
    await fetchPage(id);
  }

  async function more(): Promise<void> {
    if (serverId.value !== null && nextCursor.value !== null && !loading.value)
      await fetchPage(serverId.value, nextCursor.value);
  }

  async function read(id: string): Promise<void> {
    const found = await attempt('deploy.job.error.load', () => servers().core.deploy.jobs.get({ jobId: id }));
    if (isShown(id) && found) job.value = found;
  }

  async function readLog(id: string): Promise<void> {
    const { core } = servers();
    for (let page = 0, offset = 0; page < LOG_PAGES_MAX; page += 1) {
      const chunk = await core.deploy.jobs.log({ jobId: id, offset }).catch(() => null);
      if (chunk === null || !isShown(id)) break;
      log.value = capped(log.value + chunk.text);
      if (chunk.complete || chunk.nextOffset <= offset) break;
      offset = chunk.nextOffset;
    }
    if (isShown(id)) following.value = true;
  }

  /** Shows a job: the window watches it until it shows another, or none. */
  async function open(id: string): Promise<void> {
    if (isShown(id)) return;
    close();
    jobId.value = id;
    await servers()
      .core.deploy.jobs.watch({ jobId: id })
      .catch(() => undefined);
    await read(id);
    if (isShown(id)) await readLog(id);
  }

  function close(): void {
    const id = jobId.value;
    if (id !== null)
      void servers()
        .core.deploy.jobs.unwatch({ jobId: id })
        .catch(() => undefined);
    jobId.value = null;
    job.value = null;
    log.value = '';
    following.value = false;
    announcement.value = '';
  }

  /** Tries the Server again (a detached job): deploy.jobs.get re-attaches. */
  async function retry(): Promise<void> {
    if (jobId.value !== null) await read(jobId.value);
  }

  /** Before `files` nothing changed; after, the job restores the backups and reloads (§3.1). */
  async function cancel(): Promise<void> {
    const shown = job.value;
    if (shown)
      await attempt('deploy.job.error.cancel', () =>
        servers().core.deploy.jobs.cancel({ jobId: shown.jobId }),
      );
  }

  function onStep(step: ServerJobStep): void {
    const shown = job.value;
    if (!shown) return;
    const steps = shown.steps.some((s) => s.id === step.id)
      ? shown.steps.map((s) => (s.id === step.id ? step : s))
      : [...shown.steps, step];
    job.value = { ...shown, steps };
    if (step.state === 'pending') return;
    const { i18n } = servers();
    announcement.value = i18n.t('deploy.job.announce', {
      step: i18n.t(`deploy.job.stepName.${step.id}`),
      state: i18n.t(`deploy.job.stepState.${step.state}`),
    });
  }

  function onChanged(summary: ServerJobSummary): void {
    if (summary.serverId === serverId.value) {
      const listed = jobs.value.some((j) => j.jobId === summary.jobId);
      jobs.value = listed
        ? jobs.value.map((j) => (j.jobId === summary.jobId ? summary : j))
        : [summary, ...jobs.value];
    }
    const shown = job.value;
    if (shown?.jobId !== summary.jobId) return;
    job.value = { ...shown, ...summary };
    // A new state brings an error, a failed tail or the guard's deadline: the whole job is read again.
    if (shown.state !== summary.state) void read(summary.jobId);
  }

  function reset(): void {
    close();
    serverId.value = null;
    jobs.value = [];
    nextCursor.value = null;
    loading.value = false;
  }

  function listen(ctx: FeatureContext): () => void {
    const offs = [
      ctx.core.on('deploy.job.changed', ({ job: summary }) => onChanged(summary)),
      ctx.core.on('deploy.job.step', ({ jobId: id, step }) => {
        if (isShown(id)) onStep(step);
      }),
      ctx.core.on('deploy.job.output', ({ jobId: id, text }) => {
        if (isShown(id) && following.value) log.value = capped(log.value + text);
      }),
    ];
    return () => {
      for (const off of offs) off();
      reset();
    };
  }

  return {
    serverId,
    jobs,
    nextCursor,
    loading,
    jobId,
    job,
    log,
    following,
    announcement,
    load,
    more,
    open,
    close,
    retry,
    cancel,
    reset,
    listen,
  };
});
