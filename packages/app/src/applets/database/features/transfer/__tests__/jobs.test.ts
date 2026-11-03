import type { EventPayload, ObjectRef } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useJobsStore } from '../stores/jobs';
import {
  all,
  byTestId,
  click,
  CONNECTION_IDS,
  mountTransfer,
  overrideCore,
  paramsOf,
  settle,
  text,
  waitFor,
  watchRequests,
  type TestApp,
} from './helpers';

// WP 2.5 item 6: the jobs bottom panel (progress, cancel, reveal, error log), the running-jobs status item and a
// toast when a job finishes. Mock jobs report progress four times a second and finish after about two seconds.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const orders: ObjectRef = {
  connectionId: CONNECTION_IDS.prodEu,
  database: 'shop',
  schema: 'public',
  name: 'orders',
  kind: 'table',
};

/** Starts an export the way the dialog does: the core call, then the store hand-off. */
async function startExport(a: TestApp, filePath = '/tmp/orders.csv'): Promise<string> {
  const core = a.shell.featureContext.core;
  const { jobId } = await core.transfer.export({
    source: { kind: 'table', ref: orders, filters: null, sort: [] },
    format: 'csv',
    options: {},
    filePath,
  });
  await useJobsStore().started(core);
  await settle();
  return jobId;
}

/**
 * Ends a mock job the way the core reports a failure. The mock's jobs only ever succeed or get cancelled, so this
 * stops the job's timer and sends `job.finished` to the window that started it (the port the mock's job store keeps).
 */
function failJob(a: TestApp, jobId: string, payload: Omit<EventPayload<'job.finished'>, 'jobId'>): void {
  const store = a.mock.state.jobs as unknown as {
    jobs: Map<string, { origin: OriginPort; timer: ReturnType<typeof setTimeout> | null }>;
  };
  const job = store.jobs.get(jobId);
  if (!job) throw new Error(`No mock job ${jobId}`);
  if (job.timer) clearTimeout(job.timer);
  job.timer = null;
  a.mock.state.events.toOrigin(job.origin, 'job.finished', { jobId, ...payload });
}

async function openPanel(a: TestApp): Promise<void> {
  a.shell.featureContext.panels.open('jobs');
  await waitFor('transfer.jobs.panel');
  await settle();
}

async function until(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await settle(25);
  }
}

describe('jobs panel', () => {
  it('says so when there are no jobs', async () => {
    const a = (app = await mountTransfer(CONNECTION_IDS.prodEu));
    await openPanel(a);
    expect(byTestId('transfer.jobs.empty')).not.toBeNull();
  });

  it('lists jobs the core already runs (jobs.list) when the window starts', async () => {
    const a = (app = await mountTransfer(CONNECTION_IDS.prodEu));
    const calls = watchRequests(a);
    await startExport(a);
    expect(paramsOf(calls, 'jobs.list').length).toBeGreaterThan(0);
    await openPanel(a);
    expect(all('transfer.jobs.row.')).not.toHaveLength(0);
  });

  it('shows progress from job.progress events, in the job unit', async () => {
    const a = (app = await mountTransfer(CONNECTION_IDS.prodEu));
    const jobId = await startExport(a);
    await openPanel(a);
    await until(() => (useJobsStore().jobs.find((j) => j.jobId === jobId)?.processed ?? 0) > 0);
    const row = byTestId(`transfer.jobs.row.${jobId}`);
    expect(row?.querySelector('[data-testid="transfer.jobs.progress"]')).not.toBeNull();
    expect(row?.textContent).toMatch(/rows/);
    expect(text(`transfer.jobs.row.${jobId}`)).toContain('Export to /tmp/orders.csv');
  });

  it('cancels a running job with jobs.cancel', async () => {
    const a = (app = await mountTransfer(CONNECTION_IDS.prodEu));
    const jobId = await startExport(a);
    await openPanel(a);
    const calls = watchRequests(a);
    await click(`transfer.jobs.row.${jobId}.cancel`);
    await until(() => useJobsStore().jobs.find((j) => j.jobId === jobId)?.status === 'cancelled');
    expect(paramsOf(calls, 'jobs.cancel')).toEqual([{ jobId }]);
    expect(byTestId(`transfer.jobs.row.${jobId}.cancel`)).toBeNull();
  });

  it('says why Stop job is disabled while the job is stopping', async () => {
    const a = (app = await mountTransfer(CONNECTION_IDS.prodEu));
    const jobId = await startExport(a);
    await openPanel(a);
    const reason = (): string | null =>
      byTestId(`transfer.jobs.row.${jobId}.cancel.reason`)?.getAttribute('title') ?? null;
    expect(reason()).toBeNull();
    let release = (): void => undefined;
    overrideCore(a, {
      'jobs.cancel': () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    });
    await click(`transfer.jobs.row.${jobId}.cancel`);
    expect(reason()).toBe('The job is already stopping');
    expect((byTestId(`transfer.jobs.row.${jobId}.cancel`) as HTMLButtonElement).disabled).toBe(true);
    release();
    await until(() => reason() === null);
  });

  it('offers "Reveal in folder" for a finished job with an output', async () => {
    const a = (app = await mountTransfer(CONNECTION_IDS.prodEu));
    const reveal = vi.spyOn(a.shell.platform, 'showItemInFolder').mockImplementation(() => undefined);
    const jobId = await startExport(a, '/tmp/out/orders.csv');
    await openPanel(a);
    await until(() => useJobsStore().jobs.find((j) => j.jobId === jobId)?.status === 'ok');
    await click(`transfer.jobs.row.${jobId}.reveal`);
    expect(reveal).toHaveBeenCalledWith('/tmp/out/orders.csv');
  });

  it('shows a failed job with its error and the log summary', async () => {
    const a = (app = await mountTransfer(CONNECTION_IDS.prodEu));
    const jobId = await startExport(a);
    failJob(a, jobId, {
      status: 'error',
      error: { code: 'QUERY_ERROR', message: 'relation "orders" does not exist', retryable: false },
      summary: '3 errors:\nline 4: syntax error\nline 9: duplicate key\nline 12: syntax error',
      outputPath: null,
    });
    await openPanel(a);
    await until(() => useJobsStore().jobs.find((j) => j.jobId === jobId)?.status === 'error');
    await settle();
    expect(text(`transfer.jobs.row.${jobId}.status`)).toMatch(/failed/i);
    // The outcome is a soft status pill: a danger tone, with its text.
    expect(byTestId(`transfer.jobs.row.${jobId}.status`)?.getAttribute('data-tone')).toBe('danger');
    expect(byTestId(`transfer.jobs.row.${jobId}.status`)?.classList.contains('bg-danger-soft')).toBe(true);
    await click(`transfer.jobs.row.${jobId}.showLog`);
    const log = text(`transfer.jobs.row.${jobId}.log`);
    // WP 3.6, CONS-16: the engine error in an ErrorBlock, the summary below it.
    expect(
      document.querySelector(
        `[data-testid="transfer.jobs.row.${jobId}.log"] [data-testid="shared.errorBlock"]`,
      )?.textContent,
    ).toContain('relation "orders" does not exist');
    expect(log).toContain('line 9: duplicate key');
  });
});

describe('running-jobs status item', () => {
  it('counts running jobs, and opens the panel', async () => {
    const a = (app = await mountTransfer(CONNECTION_IDS.prodEu));
    expect(byTestId('transfer.jobs.status')).toBeNull();
    await startExport(a);
    await startExport(a, '/tmp/second.csv');
    await waitFor('transfer.jobs.status');
    expect(text('transfer.jobs.status')).toContain('2');
    await click('transfer.jobs.status');
    await waitFor('transfer.jobs.panel');
  });

  it('disappears once nothing runs', async () => {
    const a = (app = await mountTransfer(CONNECTION_IDS.prodEu));
    await startExport(a);
    await waitFor('transfer.jobs.status');
    await until(() => byTestId('transfer.jobs.status') === null);
  });
});

describe('finish toasts', () => {
  it('toasts success with a reveal action', async () => {
    const a = (app = await mountTransfer(CONNECTION_IDS.prodEu));
    const show = vi.spyOn(a.shell.featureContext.toasts, 'show');
    const reveal = vi.spyOn(a.shell.platform, 'showItemInFolder').mockImplementation(() => undefined);
    await startExport(a);
    await until(() => show.mock.calls.length > 0);
    const toast = show.mock.calls[0]?.[0];
    expect(toast?.kind).toBe('success');
    expect(toast?.title).toContain('Export to /tmp/orders.csv');
    toast?.action?.run();
    expect(reveal).toHaveBeenCalledWith('/tmp/orders.csv');
  });

  it('toasts an error and a cancellation', async () => {
    const a = (app = await mountTransfer(CONNECTION_IDS.prodEu));
    const show = vi.spyOn(a.shell.featureContext.toasts, 'show');
    const failed = await startExport(a);
    const cancelled = await startExport(a, '/tmp/b.csv');
    failJob(a, failed, {
      status: 'error',
      error: { code: 'IO_ERROR', message: 'disk full', retryable: false },
      summary: null,
      outputPath: null,
    });
    await a.shell.featureContext.core.jobs.cancel({ jobId: cancelled });
    await until(() => show.mock.calls.length >= 2);
    const kinds = show.mock.calls.map((c) => c[0].kind);
    expect(kinds).toContain('error');
    expect(kinds).toContain('info');
    expect(show.mock.calls.find((c) => c[0].kind === 'error')?.[0].description).toContain('disk full');
  });
});
