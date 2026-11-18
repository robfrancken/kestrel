import { brand } from '@suite/brand';
import {
  parseDeepLink,
  ProvisionRunSchema,
  suiteError,
  type ApprovalRequest,
  type ProvisionModuleId,
  type ProvisionPlan,
  type ServerChangeRequest,
  type ServerJob,
  type ServerJobState,
  type SuiteError,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { PlannedChangeSet } from '#core/applets/deploy/changes/plan';
import { serverJobSummary } from '#core/store/types';
import type {
  ProvisionItem,
  ProvisionTarget,
  StoredProvisionPlan,
} from '#core/applets/deploy/provision/plan';
import { createProvisionRuns, type ProvisionRunsDeps } from '#core/applets/deploy/provision/run';
import { createMemoryStore } from '#core/store/memory';
import type { AppStore } from '#core/store/types';
import { recordingEvents, recordingLogger, windowA } from '../../runtime/fakes';
import { changeSet } from '../jobs/fixtures';
import { profile } from './fixtures';

// A provisioning run (deploy Phase 3 plan §3.3, review of #315): one approval for the plan's hash, then one job per
// change set in module order, each planned again first (fake re-plan): identical, it starts; in place now, it is
// skipped; anything else stops the run, with nothing of it or after it started. A failed, reverted or cancelled job
// ends the run. A run this core lost is `detached`: deploy.provision.get only follows its job again, and only
// deploy.provision.resume continues it.

type Recheck = 'same' | 'done' | 'changed' | 'lost';

const request = (module: ProvisionModuleId): ServerChangeRequest =>
  module === 'php'
    ? { area: 'php', version: '8.4', action: 'install' }
    : ({ area: 'provision', step: module } as ServerChangeRequest);

function setup(options: { project?: boolean; decline?: boolean } = {}) {
  const store: AppStore = createMemoryStore();
  const server = store.servers.insert({
    name: 'web-1',
    host: 'web-1.example.com',
    port: 22,
    user: 'root',
    auth: 'agent',
    keyPath: null,
    jumpHosts: [],
    environment: 'staging',
    color: null,
    secretPolicy: 'store',
  });
  const events = recordingEvents();
  const approvals: ApprovalRequest[] = [];
  const registered: string[] = [];
  const rechecks: string[] = [];
  const starts: string[] = [];
  const gets: string[] = [];
  const cancels: string[] = [];
  const timeline: { outcome: string | null; data: unknown }[] = [];
  const notifications: { title: string; link: string | null }[] = [];
  const behaviour = new Map<ProvisionModuleId, Recheck>();
  let now = Date.parse('2026-10-27T09:00:00.000Z');
  let jobs = 0;
  /** While set, each start waits for it: a start in flight (review of #330, S1). */
  let held: Promise<void> | null = null;
  const target: ProvisionTarget = {
    serverId: server.id,
    profile,
    binding: { host: server.host, port: 22, user: 'root', environment: 'staging' },
  };
  const modules: ProvisionModuleId[] = ['base', 'swap', 'php', 'profile'];
  const items: ProvisionItem[] = modules.map((module) => ({
    module,
    request: request(module),
    operationsHash: module.padEnd(64, '0').slice(0, 64),
  }));
  const plan: ProvisionPlan = {
    planId: 'pp_1',
    serverId: server.id,
    serverName: 'web-1',
    profile,
    modules: [
      ...modules.map((id) => ({ id, state: 'apply' as const, found: '', changeSets: [] })),
      { id: 'time', state: 'done', found: 'UTC', changeSets: [] },
      { id: 'fail2ban', state: 'off', found: '', changeSets: [] },
    ],
    riskClass: 'provision',
    rung: { rung: 'confirm', source: 'default', team: null },
    context: options.project
      ? { projectId: 'p1', environmentKey: 'staging' }
      : { tag: 'staging', name: 'web-1' },
    hash: 'f'.repeat(64),
    serverReaches: [],
    warnings: [],
    createdAt: '2026-10-27T09:00:00.000Z',
    expiresAt: '2026-10-27T09:15:00.000Z',
  };
  const plans = new Map<string, StoredProvisionPlan>([['pp_1', { plan, run: target, items }]]);
  const job = (jobId: string): ServerJob => store.serverJobs.get(jobId)!.job;
  let runs: ReturnType<typeof createProvisionRuns>;
  const deps = (): ProvisionRunsDeps => ({
    store,
    events,
    logger: recordingLogger(),
    protection: {
      requireApproval: (input) => {
        approvals.push(input);
        return options.decline
          ? Promise.reject(suiteError('PROMPT_CANCELLED', 'Declined'))
          : Promise.resolve({ approvalId: 'ap1' });
      },
    },
    planner: {
      stored: (planId) => plans.get(planId) ?? null,
      take: (planId) => {
        const found = plans.get(planId) ?? null;
        plans.delete(planId);
        return found;
      },
      register: (registeredPlan) => registered.push(registeredPlan.hash),
      recheck: (_run, item) => {
        rechecks.push(item.module);
        switch (behaviour.get(item.module) ?? 'same') {
          case 'done':
            return Promise.resolve({ done: true });
          case 'changed':
            return Promise.reject(
              suiteError('INVALID_INPUT', 'differs', { data: { reason: 'changedSincePlan' } }),
            );
          case 'lost':
            return Promise.reject(suiteError('CONNECTION_LOST', 'gone', { retryable: true }));
          case 'same':
            return Promise.resolve({
              done: false,
              planned: {
                changeSet: { ...changeSet(server.id, item.request), riskClass: 'provision' },
              } as PlannedChangeSet,
            });
        }
      },
    },
    changes: {
      start: (planned) => {
        const jobId = `job_${++jobs}`;
        starts.push(
          planned.changeSet.request.area === 'php'
            ? 'php'
            : String((planned.changeSet.request as { step: string }).step),
        );
        store.serverJobs.put({
          job: {
            jobId,
            serverId: server.id,
            serverName: 'web-1',
            area: planned.changeSet.request.area,
            action: 'apply',
            projectId: null,
            environmentKey: null,
            state: 'running',
            startedAt: new Date(now).toISOString(),
            finishedAt: null,
            failedStep: null,
            reverted: false,
            steps: [],
            changeSet: planned.changeSet,
            error: null,
            failedTail: null,
            guardDeadline: null,
          },
          runDir: `/root/.app/jobs/${jobId}`,
        });
        return (held ?? Promise.resolve()).then(() => ({ jobId }));
      },
    },
    jobs: {
      get: (jobId) => {
        gets.push(jobId);
        return Promise.resolve(job(jobId));
      },
      cancel: (jobId) => {
        cancels.push(jobId);
        end(jobId, 'cancelled');
        return Promise.resolve();
      },
    },
    timeline: {
      append: (input) => {
        timeline.push({ outcome: input.outcome, data: input.data });
        return {} as never;
      },
    },
    notifications: {
      post: (input) => {
        notifications.push({ title: input.title, link: input.link ?? null });
        return {} as never;
      },
    },
    now: () => new Date(now),
  });
  /** The job's state changes on the Server, and the core hears of it (deploy.job.changed). */
  function end(jobId: string, state: ServerJobState, error: SuiteError | null = null) {
    const row = store.serverJobs.get(jobId)!;
    const finished = ['succeeded', 'failed', 'reverted', 'cancelled'].includes(state);
    store.serverJobs.put({
      ...row,
      job: { ...row.job, state, error, finishedAt: finished ? new Date(now).toISOString() : null },
    });
    runs.jobChanged(serverJobSummary(job(jobId)));
  }
  runs = createProvisionRuns(deps());
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const run = (provisionId: string) => store.provisionRuns.get(provisionId)!.run;
  return {
    store,
    server,
    events,
    approvals,
    registered,
    rechecks,
    starts,
    gets,
    cancels,
    timeline,
    notifications,
    behaviour,
    plans,
    plan,
    target,
    items,
    end,
    settle,
    run,
    advance: (ms: number) => (now += ms),
    get runs() {
      return runs;
    },
    hold: (until: Promise<void> | null): void => {
      held = until;
    },
    /** A new core over the same store: it lost every run it followed. */
    restart: () => {
      runs = createProvisionRuns(deps());
    },
    apply: (hash = plan.hash) => runs.apply('pp_1', hash, windowA),
  };
}

const payloadOf = (link: string | null | undefined) =>
  parseDeepLink(link ?? '', brand.executableName).payload;

const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error,
  );

const moduleStates = (run: { modules: { id: string; state: string }[] }) =>
  Object.fromEntries(run.modules.map((m) => [m.id, m.state]));

describe('applying a provisioning plan', () => {
  it('walks the provision rung for the plan’s hash, then runs one job per change set in order', async () => {
    const t = setup();
    const { provisionId } = await t.apply();
    expect(t.approvals).toEqual([
      expect.objectContaining({
        applet: 'deploy',
        riskClass: 'provision',
        target: 'web-1',
        previewHash: t.plan.hash,
        atLeast: 'confirm',
        context: { tag: 'staging', name: 'web-1' },
      }),
    ]);
    expect(payloadOf(t.approvals[0]!.link)).toEqual({ serverId: t.server.id });
    await t.settle();
    expect(t.starts).toEqual(['base']);
    expect(t.run(provisionId)).toMatchObject({ state: 'running', currentModule: 'base' });
    t.end('job_1', 'succeeded');
    await t.settle();
    t.end('job_2', 'succeeded');
    await t.settle();
    t.end('job_3', 'succeeded');
    await t.settle();
    t.end('job_4', 'succeeded');
    await t.settle();
    expect(t.rechecks).toEqual(['base', 'swap', 'php', 'profile']);
    expect(t.starts).toEqual(['base', 'swap', 'php', 'profile']);
    const run = t.run(provisionId);
    expect(ProvisionRunSchema.parse(run)).toEqual(run);
    expect(run).toMatchObject({ state: 'succeeded', currentModule: null, failedModule: null, error: null });
    expect(moduleStates(run)).toEqual({
      base: 'succeeded',
      swap: 'succeeded',
      php: 'succeeded',
      profile: 'succeeded',
      time: 'done',
      fail2ban: 'off',
    });
    expect(run.modules.find((m) => m.id === 'base')!.jobIds).toEqual(['job_1']);
    expect(t.events.of('deploy.provision.changed').length).toBeGreaterThan(4);
    expect(t.notifications.map((n) => n.title)).toEqual(['Provisioning web-1 finished']);
    expect(payloadOf(t.notifications[0]!.link)).toEqual({ serverId: t.server.id, provisionId });
    expect(t.runs.owns('job_1')).toBe(false); // finished runs own nothing
  });

  it('skips a module now in place, and stops at a change set that differs, starting nothing after', async () => {
    const t = setup();
    t.behaviour.set('swap', 'done');
    t.behaviour.set('php', 'changed');
    const { provisionId } = await t.apply();
    await t.settle();
    t.end('job_1', 'succeeded');
    await t.settle();
    expect(t.starts).toEqual(['base']);
    const run = t.run(provisionId);
    expect(run).toMatchObject({
      state: 'failed',
      failedModule: 'php',
      error: { code: 'INVALID_INPUT', data: { reason: 'changedSincePlan' } },
    });
    expect(moduleStates(run)).toMatchObject({
      base: 'succeeded',
      swap: 'skipped',
      php: 'stopped',
      profile: 'stopped',
    });
    expect(t.notifications[0]!.title).toBe('Provisioning web-1 failed at ‘php’');
  });

  it('ends the run at a failed or reverted job, the modules after it untouched', async () => {
    for (const [state, error, title] of [
      ['failed', { code: 'TOOL_FAILED', message: 'apt-get failed', retryable: false }, 'failed at ‘base’'],
      [
        'reverted',
        { code: 'INVALID_INPUT', message: 'reverted', retryable: false, data: { reason: 'sshReverted' } },
        'stopped: SSH changes were reverted',
      ],
    ] as const) {
      const t = setup();
      const { provisionId } = await t.apply();
      await t.settle();
      t.end('job_1', state, error);
      await t.settle();
      const run = t.run(provisionId);
      expect(run).toMatchObject({ state: 'failed', failedModule: 'base', error });
      expect(moduleStates(run)).toMatchObject({ base: state, swap: 'stopped', php: 'stopped' });
      expect(t.starts).toEqual(['base']);
      expect(t.notifications[0]!.title).toBe(`Provisioning web-1 ${title}`);
    }
  });

  it('follows a guarded job’s wait for fresh sessions', async () => {
    const t = setup();
    const { provisionId } = await t.apply();
    await t.settle();
    t.end('job_1', 'waitingGuard');
    await t.settle();
    expect(t.run(provisionId)).toMatchObject({ state: 'waitingGuard' });
    expect(moduleStates(t.run(provisionId)).base).toBe('waitingGuard');
    t.end('job_1', 'running');
    await t.settle();
    expect(t.run(provisionId).state).toBe('running');
  });

  it('cancels the current job and ends the run cancelled; earlier modules stay', async () => {
    const t = setup();
    const { provisionId } = await t.apply();
    await t.settle();
    t.end('job_1', 'succeeded');
    await t.settle();
    await t.runs.cancel(provisionId, windowA);
    await t.settle();
    expect(t.cancels).toEqual(['job_2']);
    const run = t.run(provisionId);
    expect(run).toMatchObject({ state: 'cancelled', failedModule: null, error: null });
    expect(moduleStates(run)).toMatchObject({ base: 'succeeded', swap: 'cancelled', php: 'stopped' });
    expect(await rejection(t.runs.cancel(provisionId, windowA))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'alreadyFinished' },
    });
    expect(t.notifications[0]!.title).toBe('Provisioning web-1 cancelled');
  });

  it('cancels a job that was starting when the cancel came (review of #330, S1)', async () => {
    const t = setup();
    let release = (): void => undefined;
    t.hold(new Promise<void>((resolve) => (release = resolve)));
    const { provisionId } = await t.apply();
    await t.settle();
    expect(t.starts).toEqual(['base']); // asked for, not yet answered
    await t.runs.cancel(provisionId, windowA);
    expect(t.cancels).toEqual([]);
    release();
    await t.settle();
    expect(t.cancels).toEqual(['job_1']);
    const run = t.run(provisionId);
    expect(run).toMatchObject({ state: 'cancelled', failedModule: null });
    expect(moduleStates(run)).toMatchObject({ base: 'cancelled', swap: 'stopped' });
    expect(t.starts).toEqual(['base']);
  });

  it('refuses a stale hash, an expired plan, and a second run on the machine', async () => {
    const t = setup();
    expect(await rejection(t.apply('e'.repeat(64)))).toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'mismatch' },
    });
    t.advance(16 * 60 * 1000);
    expect(await rejection(t.apply())).toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'expired' },
    });
    const u = setup();
    await u.apply();
    u.plans.set('pp_1', { plan: u.plan, run: u.target, items: u.items });
    expect(await rejection(u.apply())).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'provisionRunning' },
    });
    expect(await rejection(u.runs.apply('pp_none', u.plan.hash, windowA))).toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'missing' },
    });
  });

  it('refuses when the Server’s record changed since the plan', async () => {
    const t = setup();
    t.store.servers.update(t.server.id, { ...t.server, environment: 'production' });
    expect(await rejection(t.apply())).toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'mismatch' },
    });
    expect(t.approvals).toEqual([]);
  });

  // Review of #330: at apply too, no login of the machine would be locked out by the hardening approved.
  it('refuses at apply when a record of the machine now logs in by password', async () => {
    const t = setup();
    t.store.servers.insert({ ...t.server, name: 'web-1 (ops)', user: 'ops', auth: 'password' });
    expect(await rejection(t.apply())).toMatchObject({ data: { reason: 'keyLoginRequired' } });
    expect(t.approvals).toEqual([]);
  });

  it('registers the preview again when the approval is declined, and starts nothing', async () => {
    const t = setup({ decline: true });
    expect(await rejection(t.apply())).toMatchObject({ code: 'PROMPT_CANCELLED' });
    expect(t.registered).toEqual([t.plan.hash]);
    expect(t.plans.has('pp_1')).toBe(true);
    expect(t.starts).toEqual([]);
  });

  it('records a run started from a Project on its timeline, at the start and the end', async () => {
    const t = setup({ project: true });
    t.behaviour.set('swap', 'changed');
    const { provisionId } = await t.apply();
    await t.settle();
    t.end('job_1', 'succeeded');
    await t.settle();
    expect(t.timeline).toHaveLength(2);
    expect(t.timeline[0]!.outcome).toBeNull();
    expect(t.timeline[1]).toEqual({
      outcome: 'failed',
      data: {
        provisionId,
        server: 'web-1',
        modules: ['base'],
        outcome: 'failed',
        durationMs: 0,
      },
    });
    expect(t.run(provisionId)).toMatchObject({ projectId: 'p1', environmentKey: 'staging' });
  });

  it('owns its jobs while it runs: their notifications are the run’s', async () => {
    const t = setup();
    await t.apply();
    await t.settle();
    expect(t.runs.owns('job_1')).toBe(true);
    expect(t.runs.owns('job_other')).toBe(false);
  });
});

describe('a run this core lost', () => {
  it('is detached after a restart; get only follows its job again, and resume continues', async () => {
    const t = setup();
    const { provisionId } = await t.apply();
    await t.settle();
    t.restart();
    expect(t.run(provisionId).state).toBe('detached');
    // The job went on on the Server meanwhile.
    const gets = t.gets.length;
    const read = await t.runs.get(provisionId, windowA);
    expect(read.state).toBe('detached');
    expect(t.gets.slice(gets)).toEqual(['job_1']);
    t.end('job_1', 'succeeded');
    await t.settle();
    // Seeing its job end, the run waits for Continue: nothing starts.
    expect(t.run(provisionId).state).toBe('detached');
    expect(moduleStates(t.run(provisionId)).base).toBe('succeeded');
    expect(t.starts).toEqual(['base']);
    await t.runs.get(provisionId, windowA);
    expect(t.starts).toEqual(['base']);
    const resumed = await t.runs.resume(provisionId, windowA);
    expect(resumed.state).toBe('running');
    await t.settle();
    expect(t.rechecks).toEqual(['base', 'swap']);
    expect(t.starts).toEqual(['base', 'swap']);
    expect(await rejection(t.runs.resume(provisionId, windowA))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notWaiting' },
    });
  });

  // Review of #330: with nothing left to start, the run has succeeded; it needn't wait for Continue.
  it('ends succeeded when get follows its last job to the end', async () => {
    const t = setup();
    const { provisionId } = await t.apply();
    for (const jobId of ['job_1', 'job_2', 'job_3']) {
      await t.settle();
      t.end(jobId, 'succeeded');
    }
    await t.settle();
    expect(t.starts).toEqual(['base', 'swap', 'php', 'profile']);
    t.restart();
    await t.runs.get(provisionId, windowA);
    t.end('job_4', 'succeeded');
    await t.settle();
    expect(t.run(provisionId)).toMatchObject({ state: 'succeeded', currentModule: null });
    expect(moduleStates(t.run(provisionId)).profile).toBe('succeeded');
    expect(t.notifications.map((n) => n.title)).toEqual(['Provisioning web-1 finished']);
    // Read straight from the store too: a job that ended before get looked.
    const u = setup();
    const second = await u.apply();
    for (const jobId of ['job_1', 'job_2', 'job_3']) {
      await u.settle();
      u.end(jobId, 'succeeded');
    }
    await u.settle();
    u.restart();
    const row = u.store.serverJobs.get('job_4')!;
    u.store.serverJobs.put({
      ...row,
      job: { ...row.job, state: 'succeeded', finishedAt: row.job.startedAt },
    });
    expect(await u.runs.get(second.provisionId, windowA)).toMatchObject({ state: 'succeeded' });
  });

  it('shows a module reverted while the laptop slept, and the run failed (review focus 3)', async () => {
    const t = setup();
    const { provisionId } = await t.apply();
    await t.settle();
    t.end('job_1', 'waitingGuard');
    t.restart();
    // The timed revert fired on the Server; the re-attach reads the job's end.
    const row = t.store.serverJobs.get('job_1')!;
    const error = {
      code: 'INVALID_INPUT',
      message: 'reverted',
      retryable: false,
      data: { reason: 'sshReverted' },
    } as const;
    t.store.serverJobs.put({
      ...row,
      job: { ...row.job, state: 'reverted', error, finishedAt: row.job.startedAt },
    });
    const run = await t.runs.get(provisionId, windowA);
    expect(run).toMatchObject({ state: 'failed', failedModule: 'base', error });
    expect(moduleStates(run)).toMatchObject({ base: 'reverted', swap: 'stopped' });
    expect(await rejection(t.runs.resume(provisionId, windowA))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'alreadyFinished' },
    });
  });

  it('detaches when the Server can’t be reached before a job, and resume plans that module again', async () => {
    const t = setup();
    t.behaviour.set('swap', 'lost');
    const { provisionId } = await t.apply();
    await t.settle();
    t.end('job_1', 'succeeded');
    await t.settle();
    expect(t.run(provisionId)).toMatchObject({ state: 'detached', error: { code: 'CONNECTION_LOST' } });
    expect(t.starts).toEqual(['base']);
    t.behaviour.set('swap', 'same');
    await t.runs.resume(provisionId, windowA);
    await t.settle();
    expect(t.starts).toEqual(['base', 'swap']);
    expect(t.run(provisionId)).toMatchObject({ state: 'running', error: null });
  });

  it('lists a Server’s runs newest first', async () => {
    const t = setup();
    const { provisionId } = await t.apply();
    expect(t.runs.list({ serverId: t.server.id, limit: 20 })).toEqual({
      runs: [expect.objectContaining({ provisionId, state: 'running' })],
      nextCursor: null,
    });
    expect(await rejection(t.runs.get('prov_missing', windowA))).toMatchObject({ code: 'NOT_FOUND' });
  });
});
