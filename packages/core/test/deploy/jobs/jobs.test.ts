import { brand } from '@suite/brand';
import {
  ServerChangeTimelineDataSchema,
  ServerJobSchema,
  suiteError,
  type ServerJobStepId,
  type TimelineEvent,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createServerJobs, type JobStart, type ServerJobsDeps } from '#core/applets/deploy/jobs/jobs';
import type { JobEvent, JobHandle, JobOutcome, JobRunner } from '#core/applets/deploy/jobs/protocol';
import { createJobRecorder, EMAIL_NOT_STORED, jobLink } from '#core/applets/deploy/jobs/records';
import type { OutputEvent } from '#core/applets/deploy/runner/stream';
import { LOG_HEADER } from '#core/applets/deploy/server';
import { createMemoryStore } from '#core/store/memory';
import type { AppStore } from '#core/store/types';
import { recordingEvents, recordingLogger, windowA, windowB } from '../../runtime/fakes';
import { changeSet, EMAIL } from './fixtures';

// Deploy Phase 2 plan §2 choice 8, §3.1: Server change jobs followed into their records, the windows, the timeline and
// notifications; a dropped connection re-attached, a lost job detached and re-attached on deploy.jobs.get, cancels,
// and the Let's Encrypt email kept out of every record (Q6). A fake runner plays each job's events.

const at = '2026-10-23T09:00:00.000Z';
const ok: JobOutcome = {
  result: 'ok',
  failedStep: null,
  exitCode: null,
  reverted: false,
  reason: null,
  revert: null,
};
const STEPS: ServerJobStepId[] = ['lock', 'verify', 'files', 'commands', 'reload', 'unlock'];
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A job handle whose events the test plays; `drop` ends them with a retryable CONNECTION_LOST. */
function playedHandle(offset = 0) {
  const queue: (JobEvent | OutputEvent | Error)[] = [];
  let wake: (() => void) | null = null;
  const push = (item: JobEvent | OutputEvent | Error) => {
    queue.push(item);
    wake?.();
  };
  const handle: JobHandle = {
    pid: 4242,
    offset: () => offset,
    cancel: () => Promise.resolve(),
    events: (async function* () {
      for (;;) {
        const item = queue.shift();
        if (item === undefined) {
          await new Promise<void>((resolve) => (wake = resolve));
          continue;
        }
        if (item instanceof Error) throw item;
        yield item;
        if (item.type === 'job') return;
      }
    })(),
  };
  return {
    handle,
    step: (id: ServerJobStepId, state: 'running' | 'ok' | 'failed', exitCode: number | null = null) =>
      push({ type: 'step', id, state, at, exitCode }),
    output: (stepId: ServerJobStepId | null, text: string) => push({ type: 'output', stepId, text }),
    end: (outcome: JobOutcome = ok) => push({ type: 'job', outcome }),
    drop: () => push(suiteError('CONNECTION_LOST', 'dropped', { retryable: true })),
  };
}

function setup(
  options: {
    attach?: (fromOffset: number) => Promise<JobHandle>;
    store?: AppStore;
    timeoutMs?: number;
    /** What the Server's log holds. */
    log?: string;
  } = {},
) {
  const store = options.store ?? createMemoryStore();
  const server =
    store.servers.list()[0] ??
    store.servers.insert({
      name: 'web-1',
      host: 'web-1.example.com',
      port: 22,
      user: 'deploy',
      auth: 'agent',
      keyPath: null,
      jumpHosts: [],
      environment: 'staging',
      color: null,
      secretPolicy: 'store',
    });
  const events = recordingEvents();
  const logger = recordingLogger();
  const timeline: TimelineEvent[] = [];
  const notifications: unknown[] = [];
  const played: ReturnType<typeof playedHandle>[] = [];
  const starts: Parameters<JobRunner['start']>[0][] = [];
  const attaches: { runDir: string; fromOffset: number }[] = [];
  const execs: string[] = [];
  const session: SshSession = {
    exec: (command) => {
      execs.push(command);
      const log = Buffer.from(options.log ?? 'hello');
      return Promise.resolve({
        stdout: `${log.length}\n${log.toString('base64')}`,
        stderr: '',
        code: 0,
      });
    },
    spawn: () => Promise.reject(new Error('not used')),
    close: () => Promise.resolve(),
  };
  const runner: JobRunner = {
    start: (input) => {
      starts.push(input);
      const p = playedHandle();
      played.push(p);
      return Promise.resolve(p.handle);
    },
    attach: ({ runDir, fromOffset }) => {
      attaches.push({ runDir, fromOffset });
      if (options.attach) return options.attach(fromOffset);
      const p = playedHandle(fromOffset);
      played.push(p);
      return Promise.resolve(p.handle);
    },
  };
  const deps: ServerJobsDeps = {
    store,
    events,
    logger,
    record: createJobRecorder({
      timeline: { append: (input) => (timeline.push(input as TimelineEvent), input as TimelineEvent) },
      notifications: { post: (input) => (notifications.push(input), input as never) },
      store,
      logger,
    }),
    open: () => Promise.resolve(session),
    runner,
    timing: { changedMs: 0, outputMs: 0 },
    reconnectMs: [1, 1],
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  };
  const jobs = createServerJobs(deps);
  const start = (extra: Partial<JobStart> = {}) =>
    jobs.start(
      {
        changeSet: changeSet(server.id),
        home: '/home/deploy',
        build: ({ jobId, marker, files }) => ({
          text: `#!/usr/bin/env bash\n# ${jobId} ${marker} ${files.status}\n`,
          steps: STEPS,
        }),
        ...extra,
      },
      windowA,
    );
  return {
    store,
    server,
    events,
    logger,
    timeline,
    notifications,
    played,
    starts,
    attaches,
    execs,
    jobs,
    deps,
    start,
  };
}

describe('server jobs', () => {
  afterEach(() => vi.useRealTimers());

  it('starts the job in its run folder and follows it into its record, the windows, the timeline and a notification', async () => {
    const t = setup();
    const { jobId } = await t.start();
    expect(jobId).toMatch(/^job_[0-9a-f-]{36}$/);
    const runDir = `/home/deploy/.${brand.executableName}/jobs/${jobId}`;
    expect(t.starts[0]).toMatchObject({
      runDir,
      text: expect.stringContaining(`${runDir}/job.status`) as unknown,
    });
    expect(t.starts[0]?.marker).toMatch(/^[0-9a-f]{32}$/);
    expect(await t.jobs.get(jobId, windowA)).toMatchObject({
      state: 'running',
      area: 'tls',
      action: 'issue',
      projectId: 'p1',
      environmentKey: 'staging',
      steps: STEPS.map((id) => ({ id, state: 'pending' })),
    });
    const p = t.played[0]!;
    p.step('lock', 'running');
    p.output('lock', 'Locked web-1 for changes\n');
    p.step('lock', 'ok', 0);
    p.end();
    await tick();
    const job = await t.jobs.get(jobId, windowA);
    expect(ServerJobSchema.parse(job)).toMatchObject({ state: 'succeeded', reverted: false, error: null });
    expect(job.steps[0]).toMatchObject({ id: 'lock', state: 'ok', exitCode: 0 });
    expect(job.steps.slice(1).every((s) => s.state === 'skipped')).toBe(true);
    expect(t.events.of('deploy.job.changed').map((e) => e.to)).toEqual(expect.arrayContaining(['all']));
    expect(t.events.of('deploy.job.step').every((e) => e.to === windowA.id)).toBe(true);
    expect(t.events.of('deploy.job.output')).toEqual([
      {
        to: windowA.id,
        event: 'deploy.job.output',
        payload: { jobId, stepId: 'lock', text: 'Locked web-1 for changes\n' },
      },
    ]);
    expect(t.timeline).toHaveLength(1);
    expect(t.timeline[0]).toMatchObject({
      kind: 'serverChange',
      projectId: 'p1',
      environmentKey: 'staging',
      outcome: 'ok',
      targetRef: jobId,
    });
    expect(ServerChangeTimelineDataSchema.parse(t.timeline[0]?.data)).toEqual({
      jobId,
      server: 'web-1',
      area: 'tls',
      action: 'issue',
      files: ['/etc/letsencrypt/renewal-hooks/deploy/app-var-www-app'],
      outcome: 'succeeded',
    });
    expect(t.notifications).toEqual([
      expect.objectContaining({
        level: 'success',
        link: jobLink({ serverId: t.server.id, jobId }),
        projectId: 'p1',
      }),
    ]);
    expect(t.jobs.list({ serverId: t.server.id, limit: 10 }).jobs.map((j) => j.jobId)).toEqual([jobId]);
  });

  it('never keeps the Let’s Encrypt email: not in the record, the store, an event, the timeline or the log', async () => {
    const t = setup();
    const { jobId } = await t.start();
    const p = t.played[0]!;
    p.step('commands', 'running');
    // certbot quotes the email in its errors.
    p.output('commands', `An unexpected error occurred: account ${EMAIL} is not valid\n`);
    p.step('commands', 'failed', 1);
    p.end({
      result: 'failed',
      failedStep: 'commands',
      exitCode: 1,
      reverted: true,
      reason: null,
      revert: 'restored',
    });
    await vi.waitFor(() => expect(t.events.of('deploy.job.output')).toHaveLength(1));
    const job = await t.jobs.get(jobId, windowA);
    expect(job.failedTail).toBe(`An unexpected error occurred: account ${EMAIL_NOT_STORED} is not valid\n`);
    expect(job.changeSet.request).not.toHaveProperty('email');
    expect(job.changeSet.operations[1]).toMatchObject({
      argv: [
        'certbot',
        'certonly',
        '--webroot',
        '-d',
        'app.example.com',
        '--email',
        EMAIL_NOT_STORED,
        `--email=${EMAIL_NOT_STORED}`,
      ],
    });
    const everything = JSON.stringify([
      t.store.serverJobs.get(jobId),
      job,
      t.events.sent,
      t.timeline,
      t.notifications,
      t.logger.lines,
    ]);
    expect(everything).not.toContain(EMAIL);
  });

  it('keeps no failed tail for a re-attached TLS issue, whose email the core no longer knows', async () => {
    const t = setup();
    const { jobId } = await t.start();
    t.jobs.closeAll();
    const again = setup({ store: t.store });
    await again.jobs.get(jobId, windowA);
    const p = again.played[0]!;
    p.step('commands', 'running');
    p.output('commands', `account ${EMAIL} is not valid\n`);
    p.step('commands', 'failed', 1);
    p.end({
      result: 'failed',
      failedStep: 'commands',
      exitCode: 1,
      reverted: true,
      reason: null,
      revert: 'restored',
    });
    await vi.waitFor(async () => expect((await again.jobs.get(jobId, windowA)).state).toBe('reverted'));
    expect((await again.jobs.get(jobId, windowA)).failedTail).toBeNull();
    expect(JSON.stringify(again.store.serverJobs.get(jobId))).not.toContain(EMAIL);
  });

  it('masks secret-named settings in the file text a job record keeps, and keeps the rest', async () => {
    const t = setup();
    const pool = [
      '[app]',
      'user = deploy',
      'env[DB_PASSWORD] = hunter2',
      "php_admin_value[mail.smtp_password] = 'p4ss word'",
      'listen = /run/php/app.sock',
    ].join('\n');
    const worker =
      'environment=APP_ENV="production",DB_PASSWORD="s3cret",REDIS_URL="redis://u:tok3n@cache:6379"';
    const base = changeSet(t.server.id, { area: 'php', version: '8.3', action: 'install' });
    const file = base.operations[0]!;
    const { jobId } = await t.start({
      changeSet: {
        ...base,
        operations: [
          {
            ...file,
            kind: 'file',
            before: pool,
            after: `${pool}\nfastcgi_pass unix:/run/php/app.sock;`,
            diff: `+${worker}`,
          },
        ] as typeof base.operations,
      },
    });
    const stored = JSON.stringify(t.store.serverJobs.get(jobId));
    for (const secret of ['hunter2', 'p4ss word', 's3cret', 'tok3n']) expect(stored).not.toContain(secret);
    const op = (await t.jobs.get(jobId, windowA)).changeSet.operations[0];
    expect(op).toMatchObject({ kind: 'file' });
    if (op?.kind !== 'file') return;
    expect(op.before).toContain('env[DB_PASSWORD] = [redacted]');
    expect(op.before).toContain('user = deploy');
    expect(op.after).toContain('fastcgi_pass unix:/run/php/app.sock;');
    expect(op.diff).toContain('APP_ENV="production",DB_PASSWORD=[redacted],');
  });

  it('keeps a job’s time limit across a re-attach, from when it started', async () => {
    const t = setup();
    const { jobId } = await t.start();
    t.jobs.closeAll();
    const row = t.store.serverJobs.get(jobId)!;
    t.store.serverJobs.put({
      ...row,
      job: { ...row.job, startedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString() },
    });
    const again = setup({ store: t.store, timeoutMs: 30 * 60 * 1000 });
    await again.jobs.get(jobId, windowA);
    await vi.waitFor(async () =>
      expect(await again.jobs.get(jobId, windowA)).toMatchObject({
        state: 'failed',
        error: { code: 'TIMEOUT' },
      }),
    );
  });

  it('masks the email in the log it reads, and in the output a re-attach replays (review of #293)', async () => {
    const log = `$ certbot certonly --email ${EMAIL} --email=${EMAIL}\naccount ${EMAIL.toUpperCase()} is not valid\n`;
    const t = setup({ log });
    const { jobId } = await t.start();
    const read = await t.jobs.log(jobId, 0, windowA);
    expect(read.text).toBe(
      `$ certbot certonly --email ${EMAIL_NOT_STORED} --email=${EMAIL_NOT_STORED}\naccount ${EMAIL_NOT_STORED} is not valid\n`,
    );
    t.jobs.closeAll();
    // A re-attached job's core no longer knows the email: certbot's argument is masked all the same.
    const again = setup({ store: t.store, log });
    await again.jobs.get(jobId, windowA);
    again.played[0]!.output('commands', `$ certbot certonly --email ${EMAIL} --email=${EMAIL}\n`);
    await vi.waitFor(() => expect(again.events.of('deploy.job.output')).toHaveLength(1));
    expect(JSON.stringify(again.events.sent)).not.toContain(EMAIL);
    expect((await again.jobs.log(jobId, 0, windowA)).text).not.toContain(`--email ${EMAIL}`);
  });

  it('reads a log only from a run folder the core would have built', async () => {
    const t = setup();
    const { jobId } = await t.start();
    t.played[0]!.end();
    await tick();
    const row = t.store.serverJobs.get(jobId)!;
    t.store.serverJobs.put({ ...row, runDir: '/etc' });
    await expect(t.jobs.log(jobId, 0, windowA)).rejects.toThrow(/run folder/);
    expect(t.execs).toEqual([]);
  });

  it('ends reverted with the revert step before unlock, its redacted tail and why', async () => {
    const t = setup();
    const { jobId } = await t.start();
    const p = t.played[0]!;
    p.step('reload', 'running');
    p.output('reload', 'Job for nginx.service failed. Fetching https://deploy:hunter2@git.example.com\n');
    p.step('reload', 'failed', 1);
    p.step('revert', 'running');
    p.step('revert', 'ok', 0);
    p.end({
      result: 'failed',
      failedStep: 'reload',
      exitCode: 1,
      reverted: true,
      reason: null,
      revert: 'restored',
    });
    await tick();
    const job = await t.jobs.get(jobId, windowA);
    expect(job).toMatchObject({ state: 'reverted', reverted: true, failedStep: 'reload' });
    expect(job.steps.map((s) => s.id)).toEqual([
      'lock',
      'verify',
      'files',
      'commands',
      'reload',
      'revert',
      'unlock',
    ]);
    expect(job.failedTail).toContain('Job for nginx.service failed.');
    expect(job.failedTail).not.toContain('hunter2');
    expect(job.error).toMatchObject({
      code: 'TOOL_FAILED',
      message: 'reload exited with code 1, and the files were restored',
    });
    expect(t.timeline[0]).toMatchObject({ outcome: 'failed', data: { outcome: 'reverted' } });
  });

  it('reports a refusal on the Server with its reason, so the window words it', async () => {
    const t = setup();
    const { jobId } = await t.start();
    t.played[0]!.end({
      result: 'failed',
      failedStep: 'verify',
      exitCode: 3,
      reverted: false,
      reason: 'changedSincePlan',
      revert: null,
    });
    await tick();
    expect(await t.jobs.get(jobId, windowA)).toMatchObject({
      state: 'failed',
      error: { code: 'INVALID_INPUT', data: { reason: 'changedSincePlan' } },
    });
  });

  it('records no timeline entry for a Server-level job', async () => {
    const t = setup();
    const { jobId } = await t.start({
      changeSet: changeSet(t.server.id, { area: 'php', version: '8.3', action: 'install' }),
    });
    t.played[0]!.end();
    await tick();
    expect(await t.jobs.get(jobId, windowA)).toMatchObject({
      projectId: null,
      environmentKey: null,
      state: 'succeeded',
    });
    expect(t.timeline).toEqual([]);
    expect(t.notifications).toHaveLength(1);
  });

  it('re-attaches at the byte offset after a dropped connection', async () => {
    const t = setup();
    const { jobId } = await t.start();
    const first = t.played[0]!;
    first.handle.offset = () => 321;
    first.drop();
    await vi.waitFor(() => expect(t.attaches).toHaveLength(1));
    expect(t.attaches[0]?.fromOffset).toBe(321);
    t.played[1]!.end();
    await vi.waitFor(async () => expect((await t.jobs.get(jobId, windowA)).state).toBe('succeeded'));
  });

  it('detaches a job it can’t reach again, and deploy.jobs.get re-attaches it from the start of its log', async () => {
    let reachable = false;
    const later: ReturnType<typeof playedHandle>[] = [];
    const t = setup({
      attach: (fromOffset) => {
        if (!reachable) return Promise.reject(suiteError('CONNECTION_LOST', 'down', { retryable: true }));
        const p = playedHandle(fromOffset);
        later.push(p);
        return Promise.resolve(p.handle);
      },
    });
    const { jobId } = await t.start();
    t.played[0]!.drop();
    await vi.waitFor(() => expect(t.store.serverJobs.get(jobId)?.job.state).toBe('detached'));
    expect(t.store.serverJobs.get(jobId)?.job.error).toMatchObject({ code: 'CONNECTION_LOST' });
    // Still unreachable: the record says so, and the job stays detached.
    expect(await t.jobs.get(jobId, windowB)).toMatchObject({
      state: 'detached',
      error: { code: 'CONNECTION_LOST' },
    });
    reachable = true;
    expect(await t.jobs.get(jobId, windowB)).toMatchObject({ state: 'running', error: null });
    expect(t.attaches.at(-1)?.fromOffset).toBe(0);
    later[0]!.end();
    await vi.waitFor(async () => expect((await t.jobs.get(jobId, windowB)).state).toBe('succeeded'));
  });

  it('calls the start’s `succeeded` once the job succeeded, after a detach and re-attach too, and never otherwise', async () => {
    let reachable = true;
    const later: ReturnType<typeof playedHandle>[] = [];
    const t = setup({
      attach: (fromOffset) => {
        if (!reachable) return Promise.reject(suiteError('CONNECTION_LOST', 'down', { retryable: true }));
        const p = playedHandle(fromOffset);
        later.push(p);
        return Promise.resolve(p.handle);
      },
    });
    const succeeded = vi.fn();
    const { jobId } = await t.start({ succeeded });
    reachable = false;
    t.played[0]!.drop();
    await vi.waitFor(() => expect(t.store.serverJobs.get(jobId)?.job.state).toBe('detached'));
    reachable = true;
    await t.jobs.get(jobId, windowA);
    expect(succeeded).not.toHaveBeenCalled();
    later.at(-1)!.end();
    await vi.waitFor(async () => expect((await t.jobs.get(jobId, windowA)).state).toBe('succeeded'));
    expect(succeeded).toHaveBeenCalledTimes(1);

    const reverted = vi.fn();
    const second = await t.start({ succeeded: reverted });
    t.played.at(-1)!.end({
      result: 'failed',
      failedStep: 'reload',
      exitCode: 1,
      reverted: true,
      reason: null,
      revert: 'restored',
    });
    await vi.waitFor(async () => expect((await t.jobs.get(second.jobId, windowA)).state).toBe('reverted'));
    expect(reverted).not.toHaveBeenCalled();
  });

  // Monitor applet design §4.9: the monitor applet hears how its update, reboot or restart job ended.
  it('tells each listener once how a job ended, at once for one that already has, until it stops listening', async () => {
    const t = setup();
    const { jobId } = await t.start();
    const heard: string[] = [];
    const stopped: string[] = [];
    t.jobs.onEnd(jobId, (job) => heard.push(`${job.jobId} ${job.state}`));
    t.jobs.onEnd(jobId, (job) => stopped.push(job.state))();
    t.jobs.onEnd(jobId, () => {
      throw new Error('a listener that fails');
    });
    expect(heard).toEqual([]);
    t.played[0]!.end({ ...ok, result: 'failed', failedStep: 'verify', reason: 'changedSincePlan' });
    await vi.waitFor(() => expect(heard).toEqual([`${jobId} failed`]));
    expect(stopped).toEqual([]);

    const late: string[] = [];
    t.jobs.onEnd(jobId, (job) => late.push(job.error?.message ?? ''));
    expect(late).toEqual([]);
    await tick();
    expect(late).toEqual([expect.stringContaining('changed')]);
    expect(() => t.jobs.onEnd('job_missing', () => undefined)).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
  });

  it('finds a restarted core’s jobs detached', async () => {
    const t = setup();
    const { jobId } = await t.start();
    t.jobs.closeAll();
    const again = setup({ store: t.store });
    expect(again.store.serverJobs.get(jobId)?.job.state).toBe('detached');
    expect((await again.jobs.get(jobId, windowA)).state).toBe('running');
    expect(again.attaches).toEqual([
      { runDir: `/home/deploy/.${brand.executableName}/jobs/${jobId}`, fromOffset: 0 },
    ]);
  });

  it('cancels a running job through its handle, and refuses to cancel a finished one', async () => {
    const t = setup();
    const { jobId } = await t.start();
    const p = t.played[0]!;
    const cancel = vi.fn(() => {
      p.end({
        result: 'cancelled',
        failedStep: null,
        exitCode: null,
        reverted: true,
        reason: null,
        revert: 'restored',
      });
      return Promise.resolve();
    });
    p.handle.cancel = cancel;
    await t.jobs.cancel(jobId, windowA);
    expect(cancel).toHaveBeenCalledOnce();
    expect(await t.jobs.get(jobId, windowA)).toMatchObject({
      state: 'cancelled',
      reverted: true,
      error: null,
    });
    await expect(t.jobs.cancel(jobId, windowA)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'alreadyFinished' },
    });
    await expect(t.jobs.cancel('job_nope', windowA)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('says a killed job may have left files unrestored', async () => {
    const t = setup();
    const { jobId } = await t.start();
    t.played[0]!.end({
      result: 'cancelled',
      failedStep: null,
      exitCode: null,
      reverted: false,
      reason: 'killed',
      revert: null,
    });
    await tick();
    expect(await t.jobs.get(jobId, windowA)).toMatchObject({
      state: 'cancelled',
      error: { code: 'TOOL_FAILED', message: expect.stringContaining('may not be restored') as unknown },
    });
  });

  it('pages a Server’s jobs and prunes them to deploy.historyLimit', async () => {
    const t = setup();
    t.store.settings.set('deploy.historyLimit', 10);
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
      const { jobId } = await t.start();
      t.played.at(-1)!.end();
      await tick();
      ids.push(jobId);
    }
    const first = t.jobs.list({ serverId: t.server.id, limit: 4 });
    expect(first.jobs).toHaveLength(4);
    expect(first.nextCursor).toBe(first.jobs[3]?.jobId);
    const all = t.jobs.list({ serverId: t.server.id, limit: 50 }).jobs.map((j) => j.jobId);
    expect(all).toHaveLength(10);
    expect(all).not.toContain(ids[0]);
    expect(() => t.jobs.list({ serverId: t.server.id, cursor: ids[0], limit: 4 })).toThrow(
      expect.objectContaining({ data: { reason: 'cursorExpired' } }),
    );
  });

  it('reads a job’s log from the Server by offset, and watches only jobs it knows', async () => {
    const t = setup();
    const { jobId } = await t.start();
    expect(await t.jobs.log(jobId, 0, windowA)).toEqual({ text: 'hello', nextOffset: 5, complete: false });
    expect(t.execs[0]).toContain(LOG_HEADER);
    expect(t.execs[0]).toContain(`/jobs/${jobId}/log`);
    t.jobs.watch(jobId, windowB, true);
    t.played[0]!.output(null, 'to both\n');
    await vi.waitFor(() =>
      expect(
        t.events
          .of('deploy.job.output')
          .map((e) => e.to)
          .sort(),
      ).toEqual([windowA.id, windowB.id]),
    );
    expect(() => t.jobs.watch('job_nope', windowB, true)).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    await expect(t.jobs.log('job_nope', 0, windowA)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
