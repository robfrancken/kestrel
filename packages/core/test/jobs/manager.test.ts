import { suiteError, type EventPayload } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createJobManager, jobSessionKey } from '../../src/jobs';
import { killTreeOnAbort, spawnInGroup } from '../../src/jobs/process-tree';
import type { ConnectionManager, JobHandle } from '../../src/services';
import { recordingEvents, recordingLogger, windowA, windowB } from '../runtime/fakes';

// The job manager (spec 01 §4.9, 02 §6.3): one job: session per job, throttled progress, one job.finished, cancel.

type Finished = EventPayload<'job.finished'>;
type Progress = EventPayload<'job.progress'>;

function setup(options: Parameters<typeof createJobManager>[1] = {}) {
  const events = recordingEvents();
  const closed: { connectionId: string; key: string; transaction: string | undefined }[] = [];
  const connections = {
    closeSession: (connectionId: string, key: string, transaction?: 'commit' | 'rollback') => {
      closed.push({ connectionId, key, transaction });
      return Promise.resolve();
    },
  } as unknown as ConnectionManager;
  const jobs = createJobManager({ connections, events, logger: recordingLogger() }, options);
  const finished = () => events.of('job.finished').map((e) => e.payload as Finished);
  const progress = () => events.of('job.progress').map((e) => e.payload as Progress);
  return { jobs, events, closed, finished, progress };
}

const meta = { connectionId: 'conn-1', title: 'Export', origin: windowA };

async function until(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

afterEach(() => {
  vi.useRealTimers();
});

describe('createJobManager', () => {
  it('returns a running JobInfo and runs the job on a job: session', async () => {
    const { jobs, closed, finished } = setup();
    let seen: JobHandle | null = null;
    const info = jobs.start('export', meta, (job) => {
      seen = job;
      return Promise.resolve({ summary: '3 rows', outputPath: '/tmp/out.csv' });
    });
    expect(info).toMatchObject({
      kind: 'export',
      connectionId: 'conn-1',
      title: 'Export',
      status: 'running',
      processed: 0,
      total: null,
      unit: 'rows',
    });
    expect(Number.isNaN(Date.parse(info.startedAt))).toBe(false);
    await until(() => finished().length === 1);
    expect(seen!.jobId).toBe(info.jobId);
    expect(jobSessionKey(info.jobId)).toBe(`job:${info.jobId}`);
    expect(closed).toEqual([{ connectionId: 'conn-1', key: `job:${info.jobId}`, transaction: 'commit' }]);
    expect(finished()).toEqual([
      { jobId: info.jobId, status: 'ok', error: null, summary: '3 rows', outputPath: '/tmp/out.csv' },
    ]);
    expect(jobs.list()).toMatchObject([{ jobId: info.jobId, status: 'ok' }]);
  });

  it('finishes with the SuiteError when the job fails, and rolls the session back', async () => {
    const { jobs, closed, finished } = setup();
    const info = jobs.start('importCsv', meta, () => Promise.reject(suiteError('QUERY_ERROR', 'bad row')));
    await until(() => finished().length === 1);
    expect(finished()[0]).toMatchObject({
      jobId: info.jobId,
      status: 'error',
      error: { code: 'QUERY_ERROR', message: 'bad row' },
      summary: null,
      outputPath: null,
    });
    expect(closed[0]?.transaction).toBe('rollback');
    expect(jobs.list()[0]?.status).toBe('error');
  });

  it('turns a non-SuiteError into INTERNAL without its message', async () => {
    const { jobs, finished } = setup();
    jobs.start('export', meta, () => Promise.reject(new Error('password=hunter2')));
    await until(() => finished().length === 1);
    expect(finished()[0]?.error).toMatchObject({ code: 'INTERNAL' });
    expect(JSON.stringify(finished())).not.toContain('hunter2');
  });

  it('sends job.progress at most 4 times per second, ending with the latest value', async () => {
    vi.useFakeTimers();
    const { jobs, progress, finished } = setup();
    let handle!: JobHandle;
    let release!: () => void;
    const info = jobs.start('export', meta, (job) => {
      handle = job;
      return new Promise((r) => (release = () => r({})));
    });
    await vi.advanceTimersByTimeAsync(0);
    // 1,000 updates spread over one second.
    for (let i = 1; i <= 1000; i++) {
      handle.progress({ processed: i, total: 1000, unit: 'rows' });
      if (i % 10 === 0) await vi.advanceTimersByTimeAsync(10);
    }
    await vi.advanceTimersByTimeAsync(300);
    expect(progress().length).toBeLessThanOrEqual(5);
    expect(progress().length).toBeGreaterThanOrEqual(4);
    expect(progress().at(-1)).toEqual({ jobId: info.jobId, processed: 1000, total: 1000, unit: 'rows' });
    expect(jobs.list()[0]).toMatchObject({ processed: 1000, total: 1000, unit: 'rows' });
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(finished()).toHaveLength(1);
  });

  it('sends job.finished exactly once even when cancelled after finishing', async () => {
    const { jobs, finished } = setup();
    const info = jobs.start('export', meta, () => Promise.resolve({}));
    await until(() => finished().length === 1);
    jobs.cancel(info.jobId);
    await new Promise((r) => setTimeout(r, 50));
    expect(finished()).toHaveLength(1);
    expect(finished()[0]?.status).toBe('ok');
  });

  it('cancels: aborts the signal, rolls the session back and finishes as cancelled', async () => {
    const { jobs, closed, finished } = setup();
    let signal: AbortSignal | null = null;
    const info = jobs.start('runSqlFile', meta, (job) => {
      signal = job.signal;
      return new Promise((_resolve, reject) => {
        job.signal.addEventListener('abort', () => reject(suiteError('CANCELLED', 'stopped')));
      });
    });
    await until(() => signal !== null);
    jobs.cancel(info.jobId);
    expect(signal!.aborted).toBe(true);
    await until(() => finished().length === 1);
    expect(finished()[0]).toMatchObject({ jobId: info.jobId, status: 'cancelled', error: null });
    expect(closed).toEqual([{ connectionId: 'conn-1', key: `job:${info.jobId}`, transaction: 'rollback' }]);
    expect(jobs.list()[0]?.status).toBe('cancelled');
  });

  it('finishes as cancelled within the grace period even when the job ignores the signal', async () => {
    const { jobs, finished } = setup({ cancelGraceMs: 100 });
    const info = jobs.start('backup', meta, () => new Promise(() => undefined));
    const started = Date.now();
    jobs.cancel(info.jobId);
    await until(() => finished().length === 1, 2000);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(finished()[0]?.status).toBe('cancelled');
  });

  it('rejects cancelling an unknown job with NOT_FOUND', () => {
    const { jobs } = setup();
    expect(() => jobs.cancel('nope')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }) as Error);
  });

  it("routes events to the job's origin window", async () => {
    const { jobs, events } = setup();
    jobs.start('export', { ...meta, origin: windowB }, (job) => {
      job.progress({ processed: 1, unit: 'rows' });
      return Promise.resolve({});
    });
    await until(() => events.of('job.finished').length === 1);
    expect(events.sent.filter((e) => e.event.startsWith('job.')).every((e) => e.to === windowB.id)).toBe(
      true,
    );
    expect(events.of('job.progress')).toHaveLength(1);
  });

  it('lists running and finished jobs', async () => {
    const { jobs, finished } = setup();
    const a = jobs.start('export', meta, () => Promise.resolve({}));
    await until(() => finished().length === 1);
    const b = jobs.start('backup', meta, () => new Promise(() => undefined));
    expect(jobs.list().map((j) => [j.jobId, j.status])).toEqual([
      [a.jobId, 'ok'],
      [b.jobId, 'running'],
    ]);
    jobs.cancel(b.jobId);
  });
});

describe('process trees', () => {
  it('cancel kills a spawned child and its grandchild within 2 s', async () => {
    const { jobs, finished } = setup();
    const pids: number[] = [];
    const script = `
      const { spawn } = require('node:child_process');
      const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      console.log(g.pid);
      setInterval(() => {}, 1000);
    `;
    const info = jobs.start('backup', meta, (job) => {
      const child = spawnInGroup(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] });
      killTreeOnAbort(job.signal, child);
      pids.push(child.pid!);
      child.stdout!.on('data', (chunk: Buffer) => pids.push(Number(chunk.toString().trim())));
      return new Promise((_resolve, reject) =>
        child.on('exit', () => reject(suiteError('CANCELLED', 'killed'))),
      );
    });
    await until(() => pids.length === 2);
    expect(pids.every(alive)).toBe(true);
    const started = Date.now();
    jobs.cancel(info.jobId);
    await until(() => finished().length === 1 && !pids.some(alive), 2000);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(finished()[0]?.status).toBe('cancelled');
  });

  it('spawnInGroup runs a normal command to completion', async () => {
    const child = spawnInGroup(process.execPath, ['-e', 'process.stdout.write("hi")'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let out = '';
    child.stdout!.on('data', (c: Buffer) => (out += c.toString()));
    const code = await new Promise((r) => child.on('close', r));
    expect(code).toBe(0);
    expect(out).toBe('hi');
  });
});
