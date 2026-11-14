import {
  PROVISION_MODULES,
  PROVISION_RUN_JOB_IDS_MAX,
  suiteError,
  type ProvisionModuleId,
  type ProvisionProfile,
  type ProvisionRun,
  type ProvisionRunModule,
  type ProvisionRunSummary,
  type ProvisionTimelineData,
  type Server,
  type ServerJob,
  type SuiteError,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { postNotification } from '#mock-core/runtime/notifications';
import { requireApproval } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { appendTimeline } from '#mock-core/runtime/timeline';
import { hostOf } from './areas-provision';
import { changeSetFor, rungFor, stale } from './changes';
import { cancelJob, serverLink, startJob } from './jobs';
import { serverRecord } from './machine';
import { register, summaryOf } from './provision';
import { modulesFor } from './provision-modules';
import { cursorPage } from './queries';
import { withEnvironment } from './records';
import { refusal } from './refusals';
import { deployStore, type ProvisionRecord } from './store';

// Provisioning runs in the mock (deploy Phase 3 plan §3.3): apply walks the `provision` rung once for the plan's
// hash, then plays one job per change set, in module order, each starting when the one before it succeeded. A job
// that fails, reverts or is cancelled ends the run, and the modules after it are `stopped`. The mock doesn't plan each
// change set again before its job, and resume plans what is left without comparing it with the approved plan: its
// fake Server changes only through these jobs.

const FINAL: readonly ProvisionRun['state'][] = ['succeeded', 'failed', 'cancelled'];

const summaryOfRun = (run: ProvisionRun): ProvisionRunSummary => ({
  provisionId: run.provisionId,
  serverId: run.serverId,
  serverName: run.serverName,
  projectId: run.projectId,
  environmentKey: run.environmentKey,
  state: run.state,
  currentModule: run.currentModule,
  startedAt: run.startedAt,
  finishedAt: run.finishedAt,
  failedModule: run.failedModule,
});

const changed = (mock: MockState, record: ProvisionRecord): void =>
  mock.events.broadcast('deploy.provision.changed', { run: summaryOfRun(record.run) });

function provisionRecord(mock: MockState, provisionId: string): ProvisionRecord {
  const record = deployStore(mock).provisions.get(provisionId);
  if (!record) throw suiteError('NOT_FOUND', `Provisioning ${provisionId} not found`);
  return record;
}

/** The run's timeline entry (started from a Project) and its notification: names only (§3.3). */
function recordRun(mock: MockState, record: ProvisionRecord, outcome: 'start' | 'end'): void {
  const { run } = record;
  if (outcome === 'end')
    try {
      postNotification(mock, {
        applet: 'deploy',
        level: run.state === 'succeeded' ? 'success' : run.state === 'cancelled' ? 'info' : 'error',
        title:
          run.state === 'succeeded'
            ? `Provisioning ${run.serverName} finished`
            : run.state === 'cancelled'
              ? `Provisioning ${run.serverName} cancelled`
              : `Provisioning ${run.serverName} failed at ‘${run.failedModule ?? ''}’`,
        body: withEnvironment(mock, `provision · ${run.serverName}`, run.projectId, run.environmentKey),
        link: serverLink(run.serverId, run.provisionId),
        projectId: run.projectId,
        environmentKey: run.environmentKey,
      });
    } catch {
      // A notification never fails a run.
    }
  if (run.projectId === null || run.environmentKey === null) return;
  const data: ProvisionTimelineData = {
    provisionId: run.provisionId,
    server: run.serverName,
    modules: run.modules.filter((m) => m.state === 'succeeded').map((m) => m.id),
    outcome: run.state === 'succeeded' ? 'succeeded' : run.state === 'cancelled' ? 'cancelled' : 'failed',
    durationMs: Math.max(0, mock.now().getTime() - Date.parse(run.startedAt)),
  };
  try {
    appendTimeline(mock, {
      projectId: run.projectId,
      environmentKey: run.environmentKey,
      applet: 'deploy',
      kind: 'provision',
      outcome:
        outcome === 'start'
          ? null
          : run.state === 'succeeded'
            ? 'ok'
            : run.state === 'cancelled'
              ? 'cancelled'
              : 'failed',
      summary: `provision · ${run.serverName}`,
      targetRef: run.provisionId,
      rung: record.plan.plan.rung.rung,
      rungSource: record.plan.plan.rung.source,
      link: serverLink(run.serverId, run.provisionId),
      data: { ...data },
    });
  } catch {
    // Recording never fails a run.
  }
}

function end(
  mock: MockState,
  record: ProvisionRecord,
  state: ProvisionRun['state'],
  error: SuiteError | null,
): void {
  const { run } = record;
  for (const module of run.modules) if (module.state === 'pending') module.state = 'stopped';
  Object.assign(run, { state, error, currentModule: null, finishedAt: mock.iso() });
  record.jobId = null;
  changed(mock, record);
  recordRun(mock, record, 'end');
}

/** A reverted job's error: which guard's timed revert put the files or the rules back (review of #315). */
export function revertedError(module: ProvisionModuleId, job: Pick<ServerJob, 'changeSet'>): SuiteError {
  const firewall = job.changeSet.request.area === 'firewall';
  return {
    code: 'INVALID_INPUT',
    message: `No fresh session reached the Server after ‘${module}’, so its ${firewall ? 'rules' : 'changes'} went back`,
    retryable: false,
    data: { reason: firewall ? 'firewallReverted' : 'sshReverted' },
  };
}

const failedError = (module: ProvisionModuleId): SuiteError => ({
  code: 'TOOL_FAILED',
  message: `‘${module}’ failed on the Server`,
  retryable: false,
});

/** Starts the next change set's job, or ends the run once every change set ran. */
function next(mock: MockState, record: ProvisionRecord): void {
  const { run } = record;
  const item = record.queue[0];
  if (item === undefined) {
    end(mock, record, 'succeeded', null);
    return;
  }
  const module = run.modules.find((m) => m.id === item.module)!;
  const { changeSet } = item;
  const host = hostOf(mock, serverRecord(mock, run.serverId));
  module.state = 'running';
  run.currentModule = module.id;
  const jobId = startJob(
    mock,
    {
      changeSet,
      effect: record.plan.effects.get(changeSet.changeSetId) ?? (() => undefined),
      needsApproval: null,
      revertAtGuard:
        host.lockout && changeSet.request.area === 'provision' && changeSet.request.step === 'user',
      onChanged: (job) => guarding(mock, record, module, job),
      onFinished: (job) => finished(mock, record, module, job),
    },
    record.origin,
  );
  module.jobIds = [...module.jobIds, jobId].slice(-PROVISION_RUN_JOB_IDS_MAX);
  record.jobId = jobId;
  changed(mock, record);
}

/** An sshd or firewall job waits for fresh sessions: so does its module, and the run (§3.5). */
function guarding(
  mock: MockState,
  record: ProvisionRecord,
  module: ProvisionRunModule,
  job: ServerJob,
): void {
  const waiting = job.state === 'waitingGuard';
  if (FINAL.includes(record.run.state) || waiting === (module.state === 'waitingGuard')) return;
  if (waiting || module.state === 'waitingGuard') {
    module.state = waiting ? 'waitingGuard' : 'running';
    record.run.state = waiting ? 'waitingGuard' : 'running';
    changed(mock, record);
  }
}

function finished(
  mock: MockState,
  record: ProvisionRecord,
  module: ProvisionRunModule,
  job: ServerJob,
): void {
  if (FINAL.includes(record.run.state)) return;
  record.jobId = null;
  if (job.state === 'succeeded') {
    record.queue.shift();
    if (!record.queue.some((item) => item.module === module.id)) module.state = 'succeeded';
    next(mock, record);
    return;
  }
  module.state = job.state === 'reverted' ? 'reverted' : job.state === 'cancelled' ? 'cancelled' : 'failed';
  record.run.failedModule = module.state === 'cancelled' ? null : module.id;
  const error =
    job.state === 'reverted'
      ? revertedError(module.id, job)
      : job.state === 'failed'
        ? failedError(module.id)
        : null;
  end(mock, record, module.state === 'cancelled' ? 'cancelled' : 'failed', error);
}

/** deploy.provision.apply: the plan the user saw (`hash`), on the `provision` rung, then the run. */
export async function applyProvision(
  mock: MockState,
  params: { planId: string; hash: string },
  origin: OriginPort,
  signal: AbortSignal,
): Promise<{ provisionId: string }> {
  const { provisionPlans, provisions } = deployStore(mock);
  const stored = provisionPlans.get(params.planId);
  if (!stored) throw stale('provision', params.planId, 'missing');
  const { plan } = stored;
  if (params.hash !== plan.hash) throw stale('provision', plan.serverName, 'mismatch');
  if (mock.now().getTime() > Date.parse(plan.expiresAt)) {
    provisionPlans.delete(params.planId);
    throw stale('provision', plan.serverName, 'expired');
  }
  if ([...provisions.values()].some((r) => r.run.serverId === plan.serverId && !FINAL.includes(r.run.state)))
    throw refusal('INVALID_INPUT', 'provisionRunning', `${plan.serverName} is being provisioned already`);
  try {
    await requireApproval(
      mock,
      {
        applet: 'deploy',
        riskClass: 'provision',
        target: plan.serverName,
        context: plan.context,
        previewHash: plan.hash,
        summary: summaryOf(plan),
        link: serverLink(plan.serverId),
        atLeast: plan.rung.rung,
      },
      origin,
      signal,
      { atLeast: plan.rung.rung },
    );
  } catch (error) {
    // A declined prompt used the preview up: register it again while the plan is valid.
    if (provisionPlans.has(params.planId)) register(mock, plan);
    throw error;
  }
  if (!provisionPlans.delete(params.planId)) throw stale('provision', plan.serverName, 'missing');
  const projectContext = 'projectId' in plan.context ? plan.context : null;
  const record: ProvisionRecord = {
    run: {
      provisionId: `prov_${mock.id()}`,
      serverId: plan.serverId,
      serverName: plan.serverName,
      projectId: projectContext?.projectId ?? null,
      environmentKey: projectContext?.environmentKey ?? null,
      state: 'running',
      currentModule: null,
      startedAt: mock.iso(),
      finishedAt: null,
      failedModule: null,
      profile: structuredClone(plan.profile),
      modules: plan.modules.map((m) => ({
        id: m.id,
        state: m.state === 'apply' ? 'pending' : m.state,
        jobIds: [],
      })),
      error: null,
    },
    seq: provisions.size + 1,
    plan: stored,
    queue: plan.modules.flatMap((m) => m.changeSets.map((changeSet) => ({ module: m.id, changeSet }))),
    origin,
    jobId: null,
  };
  provisions.set(record.run.provisionId, record);
  recordRun(mock, record, 'start');
  next(mock, record);
  return { provisionId: record.run.provisionId };
}

/** deploy.provision.get: read-only; it never starts a job (review of #315). */
export function getProvision(mock: MockState, provisionId: string): ProvisionRun {
  return structuredClone(provisionRecord(mock, provisionId).run);
}

/**
 * deploy.provision.resume: an explicit Continue for a detached run. Each module still to run is checked and planned
 * again from the run's profile (one now in place is `skipped`), then the run goes on; nothing is approved again.
 */
export async function resumeProvision(
  mock: MockState,
  provisionId: string,
  origin: OriginPort,
): Promise<ProvisionRun> {
  const record = provisionRecord(mock, provisionId);
  const { run } = record;
  if (FINAL.includes(run.state))
    throw refusal('INVALID_INPUT', 'alreadyFinished', `Provisioning ${provisionId} already ${run.state}`);
  if (run.state !== 'detached')
    throw refusal('INVALID_INPUT', 'notWaiting', `Provisioning ${provisionId} is ${run.state}, not detached`);
  const server = serverRecord(mock, run.serverId);
  const drafts = modulesFor(mock, server, hostOf(mock, server), run.profile);
  const queue: ProvisionRecord['queue'] = [];
  for (const module of run.modules) {
    if (module.state !== 'pending' && module.state !== 'running' && module.state !== 'waitingGuard') continue;
    const draft = drafts.find((d) => d.id === module.id);
    if (draft?.state !== 'apply') {
      module.state = 'skipped';
      continue;
    }
    module.state = 'pending';
    for (const request of draft.requests) {
      const { changeSet, planned } = await changeSetFor(mock, server, request);
      record.plan.effects.set(changeSet.changeSetId, planned.effect);
      queue.push({ module: module.id, changeSet });
    }
  }
  record.queue = queue;
  record.origin = origin;
  run.state = 'running';
  next(mock, record);
  return structuredClone(run);
}

/**
 * The deploy scenario's half-1 run, which this machine's core lost after its first module (deploy Phase 3 plan §5.4):
 * what deploy.provision.resume continues.
 */
export function seedDetachedRun(mock: MockState, server: Server, profile: ProvisionProfile): void {
  const { provisions } = deployStore(mock);
  const at = new Date(mock.now().getTime() - 2 * 60 * 60 * 1000).toISOString();
  const states: Partial<Record<ProvisionModuleId, ProvisionRunModule['state']>> = {
    base: 'succeeded',
    swap: 'done',
    time: 'done',
    node: 'off',
    database: 'off',
    redis: 'off',
    unattendedUpgrades: 'off',
    fail2ban: 'off',
  };
  // As the core does, a module not built yet (monitorAccess, WP 16.14) isn't in a run.
  const modules = PROVISION_MODULES.filter((id) => id !== 'monitorAccess').map((id) => ({
    id,
    state: states[id] ?? 'pending',
    jobIds: [],
  }));
  const context = { tag: server.environment, name: server.name };
  const run: ProvisionRun = {
    provisionId: 'prov_seed_half_1',
    serverId: server.id,
    serverName: server.name,
    projectId: null,
    environmentKey: null,
    state: 'detached',
    currentModule: null,
    startedAt: at,
    finishedAt: null,
    failedModule: null,
    profile,
    modules,
    error: null,
  };
  provisions.set(run.provisionId, {
    run,
    seq: provisions.size + 1,
    plan: {
      plan: {
        planId: 'pp_seed_half_1',
        serverId: server.id,
        serverName: server.name,
        profile,
        modules: modules.map((m) => ({
          id: m.id,
          state: m.state === 'pending' ? 'apply' : 'done',
          found: '',
          changeSets: [],
        })),
        riskClass: 'provision',
        rung: rungFor(mock, context, 'provision'),
        context,
        hash: '0'.repeat(64),
        serverReaches: [],
        warnings: [],
        createdAt: at,
        expiresAt: at,
      },
      effects: new Map(),
    },
    queue: [],
    origin: null,
    jobId: null,
  });
}

export function listProvisions(
  mock: MockState,
  params: { serverId: string; cursor?: string; limit: number },
): { runs: ProvisionRunSummary[]; nextCursor: string | null } {
  const runs = [...deployStore(mock).provisions.values()]
    .filter((record) => record.run.serverId === params.serverId)
    .sort((a, b) => b.run.startedAt.localeCompare(a.run.startedAt) || b.seq - a.seq);
  const { page, nextCursor } = cursorPage(runs, (record) => record.run.provisionId, params);
  return { runs: page.map((record) => summaryOfRun(record.run)), nextCursor };
}

/** deploy.provision.cancel: the current job's cancel, then the run ends `cancelled`; earlier modules stay applied. */
export function cancelProvision(mock: MockState, provisionId: string): void {
  const record = provisionRecord(mock, provisionId);
  if (FINAL.includes(record.run.state))
    throw refusal(
      'INVALID_INPUT',
      'alreadyFinished',
      `Provisioning ${provisionId} already ${record.run.state}`,
    );
  if (record.jobId !== null) cancelJob(mock, record.jobId);
  else end(mock, record, 'cancelled', null);
}
