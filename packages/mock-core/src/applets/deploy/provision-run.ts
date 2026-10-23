import {
  suiteError,
  type ProvisionModuleId,
  type ProvisionRun,
  type ProvisionRunModule,
  type ProvisionRunSummary,
  type ProvisionTimelineData,
  type ServerJob,
  type SuiteError,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { postNotification } from '#mock-core/runtime/notifications';
import { requireApproval } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { appendTimeline } from '#mock-core/runtime/timeline';
import { hostOf } from './areas-provision';
import { stale } from './changes';
import { cancelJob, serverLink, startJob } from './jobs';
import { serverRecord } from './machine';
import { register, summaryOf } from './provision';
import { cursorPage } from './queries';
import { refusal } from './refusals';
import { deployStore, type ProvisionRecord } from './store';

// Provisioning runs in the mock (deploy Phase 3 plan §3.3): apply walks the `provision` rung once for the plan's
// hash, then plays one job per change set, in module order, each starting when the one before it succeeded. A job
// that fails, reverts or is cancelled ends the run, and the modules after it are `stopped`. The mock doesn't plan each
// change set again before its job: its fake Server changes only through these jobs.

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
        body: `provision · ${run.serverName}`,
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
      outcome: outcome === 'start' ? null : run.state === 'succeeded' ? 'ok' : run.state === 'cancelled' ? 'cancelled' : 'failed',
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

function end(mock: MockState, record: ProvisionRecord, state: ProvisionRun['state'], error: SuiteError | null): void {
  const { run } = record;
  for (const module of run.modules) if (module.state === 'pending') module.state = 'stopped';
  Object.assign(run, { state, error, currentModule: null, finishedAt: mock.iso() });
  record.jobId = null;
  changed(mock, record);
  recordRun(mock, record, 'end');
}

const ERRORS: Partial<Record<ServerJob['state'], (module: ProvisionModuleId) => SuiteError>> = {
  reverted: (module) => ({
    code: 'INVALID_INPUT',
    message: `No fresh session reached the Server after ‘${module}’, so its changes were reverted`,
    retryable: false,
    data: { reason: 'sshReverted' },
  }),
  failed: (module) => ({ code: 'TOOL_FAILED', message: `‘${module}’ failed on the Server`, retryable: false }),
};

/** Starts the next change set's job, or ends the run once every module is through. */
function next(mock: MockState, record: ProvisionRecord): void {
  const { run } = record;
  const at = run.modules.findIndex((m) => m.state === 'pending' || m.state === 'running');
  const module = run.modules[at];
  const planned = record.plan.plan.modules.find((m) => m.id === module?.id);
  if (module === undefined || planned === undefined) {
    end(mock, record, 'succeeded', null);
    return;
  }
  const changeSet = planned.changeSets[module.jobIds.length];
  if (changeSet === undefined) {
    module.state = 'succeeded';
    next(mock, record);
    return;
  }
  const host = hostOf(mock, serverRecord(mock, run.serverId));
  module.state = 'running';
  run.currentModule = module.id;
  const jobId = startJob(
    mock,
    {
      changeSet,
      effect: record.plan.effects.get(changeSet.changeSetId) ?? (() => undefined),
      needsApproval: null,
      revertAtGuard: host.lockout && changeSet.request.area === 'provision' && changeSet.request.step === 'user',
      onChanged: (job) => guarding(mock, record, module, job),
      onFinished: (job) => finished(mock, record, module, job),
    },
    record.origin,
  );
  module.jobIds.push(jobId);
  record.jobId = jobId;
  changed(mock, record);
}

/** An sshd or firewall job waits for fresh sessions: so does its module, and the run (§3.5). */
function guarding(mock: MockState, record: ProvisionRecord, module: ProvisionRunModule, job: ServerJob): void {
  const waiting = job.state === 'waitingGuard';
  if (FINAL.includes(record.run.state) || waiting === (module.state === 'waitingGuard')) return;
  if (waiting || module.state === 'waitingGuard') {
    module.state = waiting ? 'waitingGuard' : 'running';
    record.run.state = waiting ? 'waitingGuard' : 'running';
    changed(mock, record);
  }
}

function finished(mock: MockState, record: ProvisionRecord, module: ProvisionRunModule, job: ServerJob): void {
  if (FINAL.includes(record.run.state)) return;
  if (job.state === 'succeeded') {
    next(mock, record);
    return;
  }
  module.state = job.state === 'reverted' ? 'reverted' : job.state === 'cancelled' ? 'cancelled' : 'failed';
  record.run.failedModule = module.state === 'cancelled' ? null : module.id;
  end(mock, record, module.state === 'cancelled' ? 'cancelled' : 'failed', ERRORS[job.state]?.(module.id) ?? null);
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
      modules: plan.modules.map((m) => ({ id: m.id, state: m.state === 'apply' ? 'pending' : m.state, jobIds: [] })),
      error: null,
    },
    seq: provisions.size + 1,
    plan: stored,
    origin,
    jobId: null,
  };
  provisions.set(record.run.provisionId, record);
  recordRun(mock, record, 'start');
  next(mock, record);
  return { provisionId: record.run.provisionId };
}

export function getProvision(mock: MockState, provisionId: string): ProvisionRun {
  return structuredClone(provisionRecord(mock, provisionId).run);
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
    throw refusal('INVALID_INPUT', 'alreadyFinished', `Provisioning ${provisionId} already ${record.run.state}`);
  if (record.jobId !== null) cancelJob(mock, record.jobId);
  else end(mock, record, 'cancelled', null);
}
