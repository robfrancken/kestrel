import type { EventPayload } from '@suite/contracts';

import type { FeatureContext } from '../../../../../shell/types';
import { useJobsStore, type JobEntry } from '../stores/jobs';

// Keeps the jobs store current from the core's events (spec 02 §6.3) and shows a toast when a job finishes. A
// job's events can beat the dialog's own `jobs.list`; an unknown job id reloads the list first.

const TOAST_KIND = { ok: 'success', error: 'error', cancelled: 'info' } as const;

export function listenForJobs(ctx: FeatureContext): () => void {
  const jobs = useJobsStore();
  const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
  const reload = (): Promise<void> => jobs.refresh(ctx.core).catch(() => undefined);

  function toast(job: JobEntry): void {
    if (job.status === 'running') return;
    const output = job.outputPath;
    ctx.toasts.show({
      kind: TOAST_KIND[job.status],
      title: t(`transfer.toast.${job.status}`, { title: job.title }),
      ...(job.error?.message || job.summary ? { description: job.error?.message ?? job.summary ?? '' } : {}),
      ...(job.status === 'ok' && output
        ? { action: { label: t('transfer.jobs.reveal'), run: () => ctx.platform.showItemInFolder(output) } }
        : {}),
    });
  }

  function onFinished(event: EventPayload<'job.finished'>): void {
    const known = jobs.jobs.some((j) => j.jobId === event.jobId);
    if (known) {
      const done = jobs.finished(event);
      if (done) toast(done);
      return;
    }
    void reload().then(() => {
      const done = jobs.finished(event);
      if (done) toast(done);
    });
  }

  function onProgress(event: EventPayload<'job.progress'>): void {
    if (!jobs.progressed(event)) void reload().then(() => jobs.progressed(event));
  }

  const offs = [ctx.core.on('job.progress', onProgress), ctx.core.on('job.finished', onFinished)];
  void reload();
  return () => {
    for (const off of offs) off();
  };
}
