import { ftError, type JobInfo, type JobKind } from '@freetable/contracts';
import type { OriginPort } from '@freetable/rpc';

import type { MockState } from './state';

// Transfer jobs, simulated (spec 01 §4.9): progress four times a second, then job.finished.

const STEPS = 8;
const STEP_MS = 250;

interface Job {
  info: JobInfo;
  timer: ReturnType<typeof setTimeout> | null;
  origin: OriginPort;
}

export class JobStore {
  private readonly jobs = new Map<string, Job>();

  constructor(private readonly mock: MockState) {}

  start(
    origin: OriginPort,
    kind: JobKind,
    meta: {
      connectionId: string;
      title: string;
      total: number;
      unit: JobInfo['unit'];
      outputPath: string | null;
    },
  ): JobInfo {
    const info: JobInfo = {
      jobId: this.mock.runtimeId('job'),
      kind,
      connectionId: meta.connectionId,
      title: meta.title,
      startedAt: this.mock.iso(),
      status: 'running',
      processed: 0,
      total: meta.total,
      unit: meta.unit,
    };
    const job: Job = { info, timer: null, origin };
    this.jobs.set(info.jobId, job);
    let step = 0;
    const tick = (): void => {
      step++;
      info.processed = Math.round((meta.total * step) / STEPS);
      this.mock.events.toOrigin(origin, 'job.progress', {
        jobId: info.jobId,
        processed: info.processed,
        total: meta.total,
        unit: meta.unit,
        message: `${info.processed.toLocaleString('en')} of ${meta.total.toLocaleString('en')} ${meta.unit}`,
      });
      if (step < STEPS) {
        job.timer = setTimeout(tick, STEP_MS);
        return;
      }
      job.timer = null;
      info.status = 'ok';
      this.mock.events.toOrigin(origin, 'job.finished', {
        jobId: info.jobId,
        status: 'ok',
        error: null,
        summary: `${meta.total.toLocaleString('en')} ${meta.unit} done`,
        outputPath: meta.outputPath,
      });
    };
    job.timer = setTimeout(tick, STEP_MS);
    return structuredClone(info);
  }

  list(): JobInfo[] {
    return [...this.jobs.values()].map((job) => structuredClone(job.info));
  }

  cancel(jobId: string): void {
    const job = this.jobs.get(jobId);
    if (!job) throw ftError('NOT_FOUND', `Job ${jobId} not found`);
    if (job.info.status !== 'running') return;
    if (job.timer) clearTimeout(job.timer);
    job.timer = null;
    job.info.status = 'cancelled';
    this.mock.events.toOrigin(job.origin, 'job.finished', {
      jobId,
      status: 'cancelled',
      error: null,
      summary: null,
      outputPath: null,
    });
  }

  /** Stops every timer (when the mock closes). */
  stopAll(): void {
    for (const job of this.jobs.values()) if (job.timer) clearTimeout(job.timer);
  }
}
