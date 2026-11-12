import { brand } from '@suite/brand';
import {
  formatDeepLink,
  SERVER_JOB_LOG_CHUNK_MAX_BYTES,
  SERVER_JOB_OUTPUT_EVENT_MAX_BYTES,
  suiteError,
  type ServerChangeSet,
  type ServerChangeTimelineData,
  type ServerJob,
  type ServerJobState,
  type ServerJobStep,
  type ServerJobStepId,
  type ServerJobSummary,
  type ServerOperation,
  type TimelineOutcome,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { postNotification } from '#mock-core/runtime/notifications';
import type { MockState } from '#mock-core/runtime/state';
import { appendTimeline } from '#mock-core/runtime/timeline';
import { cursorPage } from './queries';
import { clampBytes, logChunk, refusal } from './refusals';
import { withEnvironment } from './records';
import { play, toWindows } from './stage';
import { deployStore, stopTimers, type ChangeRecord, type JobRecord } from './store';

// Server change jobs in the mock (deploy Phase 2 plan §3.1): a change set's steps played on timers, as the detached
// job plays them on the Server: lock, verify, packages, files, validate, commands, reload, the firewall's guard and
// unlock. A job tied to a Project environment writes a `serverChange` timeline entry, and every job ends with a
// notification that opens the Server page at it.

const FINAL: readonly ServerJobState[] = ['succeeded', 'failed', 'reverted', 'cancelled'];

/** How long the firewall's timed revert waits for a fresh connection (§3.5). */
const GUARD_MS = 120_000;

export function jobRecord(mock: MockState, jobId: string): JobRecord {
  const record = deployStore(mock).jobs.get(jobId);
  if (!record) throw suiteError('NOT_FOUND', `Job ${jobId} not found`);
  return record;
}

export const jobSummary = (job: ServerJob): ServerJobSummary => ({
  jobId: job.jobId,
  serverId: job.serverId,
  serverName: job.serverName,
  area: job.area,
  action: job.action,
  projectId: job.projectId,
  environmentKey: job.environmentKey,
  state: job.state,
  startedAt: job.startedAt,
  finishedAt: job.finishedAt,
  failedStep: job.failedStep,
  reverted: job.reverted,
});

function changed(mock: MockState, record: JobRecord): void {
  mock.events.broadcast('deploy.job.changed', { job: jobSummary(record.job) });
  record.onChanged?.(record.job);
}

function print(mock: MockState, record: JobRecord, stepId: ServerJobStepId | null, text: string): void {
  record.log += text;
  for (let rest = text; rest !== '';) {
    const chunk = clampBytes(rest, SERVER_JOB_OUTPUT_EVENT_MAX_BYTES);
    rest = rest.slice(chunk.length);
    toWindows(mock, record, 'deploy.job.output', { jobId: record.job.jobId, stepId, text: chunk });
  }
}

function setStep(
  mock: MockState,
  record: JobRecord,
  step: ServerJobStep,
  patch: Partial<ServerJobStep>,
): void {
  Object.assign(step, patch);
  toWindows(mock, record, 'deploy.job.step', { jobId: record.job.jobId, step: structuredClone(step) });
}

/** deploy.openServer at the job. */
export const jobLink = (job: Pick<ServerJob, 'serverId' | 'jobId'>): string =>
  formatDeepLink(
    { commandId: 'deploy.openServer', payload: { serverId: job.serverId, jobId: job.jobId } },
    brand.executableName,
  );

/** deploy.openServer: the Server page, or a provisioning run on it (deploy Phase 3 plan §3.3). */
export const serverLink = (serverId: string, provisionId?: string): string =>
  formatDeepLink(
    {
      commandId: 'deploy.openServer',
      payload: provisionId === undefined ? { serverId } : { serverId, provisionId },
    },
    brand.executableName,
  );

const COMMAND_STEPS: Partial<Record<string, ServerJobStepId>> = { validate: 'validate', reload: 'reload' };

/** The steps a change set's job runs, each with what it prints. */
function plannedSteps(changeSet: ServerChangeSet): [ServerJobStepId, string][] {
  const ops = changeSet.operations;
  const argv = (op: ServerOperation): string =>
    op.kind === 'command' ? `$ ${op.sudo ? 'sudo -n -- ' : ''}${op.argv.join(' ')}\n` : '';
  const commands = (step: ServerJobStepId) =>
    ops
      .filter((op) => op.kind === 'command' && (COMMAND_STEPS[op.why] ?? 'commands') === step)
      .map(argv)
      .join('');
  const files = ops.flatMap((op) => (op.kind === 'file' ? [op] : []));
  const packages = ops.flatMap((op) => (op.kind === 'packages' ? [op] : []));
  const steps: [ServerJobStepId, string][] = [
    ['lock', `Locked ${changeSet.serverName} for changes\n`],
    [
      'verify',
      files.length === 0 ? 'Nothing to verify\n' : files.map((f) => `${f.path} is as planned\n`).join(''),
    ],
  ];
  if (packages.length > 0)
    steps.push([
      'packages',
      packages
        .map(
          (p) =>
            `apt-get ${p.install.length > 0 ? `install ${p.install.join(' ')}` : `remove ${p.remove.join(' ')}`}\n`,
        )
        .join(''),
    ]);
  if (files.length > 0)
    steps.push([
      'files',
      files.map((f) => (f.after === null ? `Removed ${f.path}\n` : `Wrote ${f.path}\n`)).join(''),
    ]);
  for (const step of ['validate', 'commands', 'reload'] as const) {
    const text = commands(step);
    if (text !== '') steps.push([step, text]);
  }
  if (changeSet.request.area === 'firewall' && changeSet.request.action !== 'disable')
    steps.push(['guard', 'Reverting in 120 s unless a fresh connection reaches the Server\n']);
  // Deploy Phase 3 plan §3.5: every sshd change waits for fresh sessions for each login the user keeps.
  if (changeSet.request.area === 'provision' && ['user', 'ssh'].includes(changeSet.request.step))
    steps.push(['guard', 'Restoring sshd in 120 s unless fresh sessions log in as every kept user\n']);
  steps.push(['unlock', `Unlocked ${changeSet.serverName}\n`]);
  return steps;
}

/** A new job for the change set, as the Server's run folder holds it. */
export function newJob(
  mock: MockState,
  changeSet: ServerChangeSet,
  jobId: string,
  startedAt: string,
): ServerJob {
  const { request } = changeSet;
  return {
    jobId,
    serverId: changeSet.serverId,
    serverName: changeSet.serverName,
    area: request.area,
    action: 'action' in request ? request.action : 'apply',
    projectId: 'projectId' in request ? request.projectId : null,
    environmentKey: 'environmentKey' in request ? request.environmentKey : null,
    state: 'running',
    startedAt,
    finishedAt: null,
    failedStep: null,
    reverted: false,
    steps: plannedSteps(changeSet).map(([id]) => ({
      id,
      state: 'pending',
      startedAt: null,
      durationMs: null,
      exitCode: null,
    })),
    changeSet,
    error: null,
    failedTail: null,
    guardDeadline: null,
  };
}

export function addJob(mock: MockState, record: JobRecord): void {
  const store = deployStore(mock);
  record.seq = store.jobs.size + 1;
  store.jobs.set(record.job.jobId, record);
}

const OUTCOMES: Partial<Record<ServerJobState, TimelineOutcome>> = {
  succeeded: 'ok',
  failed: 'failed',
  reverted: 'failed',
  cancelled: 'cancelled',
};

/** The job's timeline entry and notification: names and paths, never a file's contents (§5.7). */
function recordJob(mock: MockState, { job }: JobRecord): void {
  const subject = `Changes to ${job.serverName}`;
  const title =
    job.state === 'succeeded'
      ? `${subject} applied`
      : job.state === 'cancelled'
        ? `${subject} cancelled`
        : job.reverted
          ? `${subject} were reverted`
          : `${subject} failed`;
  try {
    postNotification(mock, {
      applet: 'deploy',
      level: job.state === 'succeeded' ? 'success' : job.state === 'cancelled' ? 'info' : 'error',
      title,
      body: withEnvironment(
        mock,
        `${job.area} ${job.action} · ${job.serverName}`,
        job.projectId,
        job.environmentKey,
      ),
      link: jobLink(job),
      projectId: job.projectId,
      environmentKey: job.environmentKey,
    });
  } catch {
    // A notification never fails a job.
  }
  if (job.projectId === null || job.environmentKey === null) return;
  const data: ServerChangeTimelineData = {
    jobId: job.jobId,
    server: job.serverName,
    area: job.area,
    action: job.action,
    files: job.changeSet.operations.flatMap((op) => (op.kind === 'file' ? [op.path] : [])),
    outcome:
      job.state === 'succeeded'
        ? 'succeeded'
        : job.state === 'cancelled'
          ? 'cancelled'
          : job.reverted
            ? 'reverted'
            : 'failed',
  };
  try {
    appendTimeline(mock, {
      projectId: job.projectId,
      environmentKey: job.environmentKey,
      applet: 'deploy',
      kind: 'serverChange',
      outcome: OUTCOMES[job.state] ?? null,
      summary: `${job.area} ${job.action} · ${job.serverName}`,
      targetRef: job.jobId,
      rung: job.changeSet.rung.rung,
      rungSource: job.changeSet.rung.source,
      link: jobLink(job),
      data: { ...data },
    });
  } catch {
    // As the approval recorder: recording never fails a job.
  }
}

function finish(mock: MockState, record: JobRecord, state: ServerJobState, reverted = false): void {
  stopTimers(record);
  const { job } = record;
  for (const step of job.steps)
    if (step.state === 'running' || step.state === 'pending')
      setStep(mock, record, step, { state: 'cancelled' });
  Object.assign(job, { state, reverted, finishedAt: mock.iso(), guardDeadline: null });
  recordJob(mock, record);
  changed(mock, record);
  record.onFinished?.(structuredClone(job));
}

/** Starts the job on the fake Server; it changes the Server once every step succeeded. */
export function startJob(mock: MockState, change: ChangeRecord, origin: OriginPort | null): string {
  const record: JobRecord = {
    job: newJob(mock, change.changeSet, `job_${mock.id()}`, mock.iso()),
    seq: 0,
    origin,
    watchers: new Map(),
    timers: new Set(),
    log: '',
    effect: change.effect,
    ...(change.onFinished === undefined ? {} : { onFinished: change.onFinished }),
    ...(change.onChanged === undefined ? {} : { onChanged: change.onChanged }),
  };
  addJob(mock, record);
  changed(mock, record);
  const texts = new Map(plannedSteps(change.changeSet));
  const ticks = record.job.steps.flatMap((step) => {
    let started = 0;
    // The guard retries a fresh connection before it cancels the revert (§3.5).
    const retry =
      step.id === 'guard' ? [() => print(mock, record, step.id, 'Opening a fresh connection…\n')] : [];
    return [
      () => {
        started = mock.now().getTime();
        setStep(mock, record, step, { state: 'running', startedAt: mock.iso() });
        print(mock, record, step.id, texts.get(step.id) ?? '');
        if (step.id === 'guard') {
          Object.assign(record.job, {
            state: 'waitingGuard',
            guardDeadline: new Date(started + GUARD_MS).toISOString(),
          });
          changed(mock, record);
        }
      },
      ...retry,
      () => {
        if (step.id === 'guard' && change.revertAtGuard === true) {
          // No fresh session got through: the timed revert put the files back, and nothing else ran.
          print(mock, record, step.id, 'No fresh session reached the Server: sshd was restored\n');
          setStep(mock, record, step, { state: 'failed', durationMs: GUARD_MS, exitCode: 1 });
          record.job.steps.splice(-1, 0, {
            id: 'revert',
            state: 'ok',
            startedAt: mock.iso(),
            durationMs: 0,
            exitCode: 0,
          });
          record.job.failedStep = 'guard';
          finish(mock, record, 'reverted', true);
          return false;
        }
        if (step.id === 'guard') {
          print(mock, record, step.id, 'Reached from a fresh connection: the revert is cancelled\n');
          Object.assign(record.job, { state: 'running', guardDeadline: null });
        }
        setStep(mock, record, step, {
          state: 'ok',
          durationMs: Math.max(0, mock.now().getTime() - started),
          exitCode: 0,
        });
      },
    ];
  });
  play(mock, record, [
    ...ticks,
    () => {
      record.effect();
      finish(mock, record, 'succeeded');
    },
  ]);
  return record.job.jobId;
}

/** deploy.jobs.cancel: before `files` nothing changed; after, the backups are restored and the job is reverted. */
export function cancelJob(mock: MockState, jobId: string): void {
  const record = jobRecord(mock, jobId);
  const { job } = record;
  if (FINAL.includes(job.state))
    throw refusal('INVALID_INPUT', 'alreadyFinished', `Job ${jobId} already ${job.state}`);
  const wrote = job.steps.some((step) => step.id === 'files' && step.state === 'ok');
  print(mock, record, null, wrote ? 'Cancelled: restored the files\n' : 'Cancelled\n');
  if (wrote)
    job.steps.splice(-1, 0, { id: 'revert', state: 'ok', startedAt: mock.iso(), durationMs: 0, exitCode: 0 });
  finish(mock, record, 'cancelled', wrote);
}

export function listJobs(
  mock: MockState,
  params: { serverId: string; cursor?: string; limit: number },
): { jobs: ServerJobSummary[]; nextCursor: string | null } {
  const jobs = [...deployStore(mock).jobs.values()]
    .filter((record) => record.job.serverId === params.serverId)
    .sort((a, b) => b.job.startedAt.localeCompare(a.job.startedAt) || b.seq - a.seq);
  const { page, nextCursor } = cursorPage(jobs, (record) => record.job.jobId, params);
  return { jobs: page.map((record) => jobSummary(record.job)), nextCursor };
}

export const getJob = (mock: MockState, jobId: string): ServerJob =>
  structuredClone(jobRecord(mock, jobId).job);

export function watchJob(mock: MockState, jobId: string, origin: OriginPort, on: boolean): void {
  const { watchers } = jobRecord(mock, jobId);
  if (on) watchers.set(origin.id, origin);
  else watchers.delete(origin.id);
}

/** deploy.jobs.log: from a byte offset, at most SERVER_JOB_LOG_CHUNK_MAX_BYTES, cut on a character boundary. */
export function jobLog(mock: MockState, jobId: string, offset: number) {
  const record = jobRecord(mock, jobId);
  return logChunk(record.log, offset, SERVER_JOB_LOG_CHUNK_MAX_BYTES, FINAL.includes(record.job.state));
}
