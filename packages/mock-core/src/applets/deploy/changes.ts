import { brand } from '@suite/brand';
import {
  PREVIEW_TTL_MS,
  suiteError,
  type ApprovalContext,
  type DeployRungInfo,
  type PreviewRequiredData,
  type RiskClass,
  type Server,
  type ServerChangeRequest,
  type ServerChangeSet,
  type ServerOperation,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { sha256Hex } from '#mock-core/runtime/hash';
import { effective, registerPreview, requireApproval } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { planFirewall } from './areas-firewall';
import { planMonitorAccess } from './areas-monitor-access';
import { planBackup, planHeartbeat } from './areas-timers';
import { planProvisionStep } from './areas-provision';
import { planPhp, planService } from './areas-packages';
import { planCron, planWorkers } from './areas-processes';
import { planSite, planTls } from './areas-sites';
import { planKeepLive, type Planned } from './change-ops';
import { serverLink, startJob } from './jobs';
import { machineOf, serverRecord, type FakeMachine } from './machine';
import { refusal } from './refusals';
import { deployStore } from './store';
import { approved, usableTarget } from './target';

// Change sets in the mock (deploy Phase 2 plan §3.1): each request renders its files from the project file, diffs
// them against the fake Server's, and lists its commands as argv (the areas-*.ts modules); the hash covers it all, and
// apply walks the change set's rung for exactly that hash before a job plays it (jobs.ts).

function planArea(
  mock: MockState,
  server: Server,
  machine: FakeMachine,
  request: ServerChangeRequest,
): Planned | Promise<Planned> {
  switch (request.area) {
    case 'site':
      return planSite(mock, server, machine, request);
    case 'tls':
      return planTls(mock, server, machine, request);
    case 'php':
      return planPhp(machine, request);
    case 'service':
      return planService(machine, request);
    case 'workers':
      return planWorkers(mock, server, machine, request);
    case 'cron':
      return planCron(mock, server, machine, request);
    case 'firewall':
      return planFirewall(machine, request);
    case 'keepLive':
      return planKeepLive(machine, request);
    case 'provision':
      return planProvisionStep(mock, server, machine, request);
    case 'backup':
      return planBackup(mock, server.id, machine, request);
    case 'heartbeat':
      return planHeartbeat(mock, server.id, machine, request);
    case 'monitorAccess':
      return planMonitorAccess(mock, server, machine, request);
  }
}

const contextOf = (server: Server, request: ServerChangeRequest): ApprovalContext =>
  'projectId' in request
    ? { projectId: request.projectId, environmentKey: request.environmentKey }
    : { tag: server.environment, name: server.name };

export function rungFor(mock: MockState, context: ApprovalContext, riskClass: RiskClass): DeployRungInfo {
  const { policy } = effective(mock, context);
  const source = policy.sources[riskClass];
  return { rung: policy.rungs[riskClass], source, team: source === 'team' ? policy.team : null };
}

/** Facts only: `site apply · shop-staging · 2 files, 6 commands`. */
function summaryOf(changeSet: Pick<ServerChangeSet, 'request' | 'serverName' | 'operations'>): string {
  const { request, operations } = changeSet;
  const count = (kind: ServerOperation['kind']) => operations.filter((op) => op.kind === kind).length;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const action = 'action' in request ? request.action : 'apply';
  return `${request.area} ${action} · ${changeSet.serverName} · ${plural(count('file'), 'file')}, ${plural(count('command'), 'command')}`;
}

/** deploy.changes.plan. INVALID_INPUT `sudoRequired` before anything else without root or passwordless sudo. */
export async function planChange(
  mock: MockState,
  params: { serverId: string; request: ServerChangeRequest },
): Promise<ServerChangeSet> {
  // A provisioning step is planned only with the rest of its provisioning run (review of #315).
  if (params.request.area === 'provision')
    throw refusal(
      'INVALID_INPUT',
      'provisionOnly',
      'Provisioning steps are planned with the rest of a provisioning run',
    );
  const server = serverRecord(mock, params.serverId);
  const { changeSet, planned, bound } = await changeSetFor(mock, server, params.request);
  register(mock, changeSet);
  deployStore(mock).changeSets.set(changeSet.changeSetId, {
    changeSet,
    effect: planned.effect,
    needsApproval: planned.needsApproval ?? null,
    ...(bound === null || !planned.bound ? {} : { bound: { digest: bound, now: planned.bound } }),
  });
  return structuredClone(changeSet);
}

/**
 * A change set for the request on the Server, neither registered nor kept: deploy.changes.plan's, and each of a
 * provisioning plan's (deploy Phase 3 plan §3.3), which one approval covers together.
 */
export async function changeSetFor(
  mock: MockState,
  server: Server,
  request: ServerChangeRequest,
): Promise<{ changeSet: ServerChangeSet; planned: Planned; bound: string | null }> {
  const machine = machineOf(mock, server.id);
  if (machine.privilege !== 'root' && machine.privilege !== 'sudo')
    throw refusal(
      'INVALID_INPUT',
      'sudoRequired',
      `${server.name} needs root or passwordless sudo for changes`,
      `Add "${server.user} ALL=(ALL) NOPASSWD: ALL" to its sudoers. ${brand.name} never asks for a sudo password.`,
    );
  if (machine.appUser === 'root' && ['site', 'workers', 'cron'].includes(request.area))
    throw refusal(
      'INVALID_INPUT',
      'appUserRoot',
      'The deploy path belongs to root: the app never runs as root',
    );
  const planned = await planArea(mock, server, machine, request);
  const context = contextOf(server, request);
  const createdAt = mock.iso();
  const facts = {
    serverId: server.id,
    request: structuredClone(request),
    operations: planned.operations,
    riskClass: planned.riskClass,
    createdAt,
  };
  const bound = planned.bound ? await planned.bound() : null;
  const hash = await sha256Hex(
    JSON.stringify({ applet: 'deploy', ...facts, ...(bound === null ? {} : { bound }) }),
  );
  const changeSet: ServerChangeSet = {
    changeSetId: `cs_${mock.id()}`,
    serverName: server.name,
    ...facts,
    rung: rungFor(mock, context, planned.riskClass),
    context,
    hash,
    serverReaches: planned.serverReaches,
    warnings: planned.warnings,
    expiresAt: new Date(Date.parse(createdAt) + PREVIEW_TTL_MS).toISOString(),
  };
  return { changeSet, planned, bound };
}

const register = (mock: MockState, changeSet: ServerChangeSet): void => {
  registerPreview(mock, {
    applet: 'deploy',
    riskClass: changeSet.riskClass,
    target: changeSet.serverName,
    payloadHash: changeSet.hash,
    summary: summaryOf(changeSet),
  });
};

export const stale = (riskClass: RiskClass, target: string, reason: PreviewRequiredData['reason']) =>
  suiteError(
    'PREVIEW_REQUIRED',
    reason === 'missing'
      ? 'Review the changes first'
      : reason === 'expired'
        ? 'The changes are older than 15 minutes'
        : 'The changes differ from the ones you saw',
    {
      hint: 'Review the changes again, then apply them.',
      data: { riskClass, target, reason } satisfies PreviewRequiredData,
    },
  );

/** deploy.changes.apply: the change set the user saw (`hash`), on its rung, then a job; each change set applies once. */
export async function applyChange(
  mock: MockState,
  params: { changeSetId: string; hash: string },
  origin: OriginPort,
  signal: AbortSignal,
): Promise<{ jobId: string }> {
  const { changeSets } = deployStore(mock);
  const change = changeSets.get(params.changeSetId);
  if (!change) throw stale('write', params.changeSetId, 'missing');
  const { changeSet } = change;
  if (params.hash !== changeSet.hash) throw stale(changeSet.riskClass, changeSet.serverName, 'mismatch');
  if (mock.now().getTime() > Date.parse(changeSet.expiresAt)) {
    changeSets.delete(params.changeSetId);
    throw stale(changeSet.riskClass, changeSet.serverName, 'expired');
  }
  if (change.bound && (await change.bound.now()) !== change.bound.digest)
    throw stale(changeSet.riskClass, changeSet.serverName, 'mismatch');
  if (change.needsApproval) {
    const target = usableTarget(mock, change.needsApproval.projectId, change.needsApproval.environmentKey);
    if (!approved(mock, target))
      throw refusal(
        'DEPLOY_TARGET_INVALID',
        'recipeNotApproved',
        `This machine hasn’t allowed the worker and cron lines for ${target.environment.name}`,
      );
  }
  try {
    await requireApproval(
      mock,
      {
        applet: 'deploy',
        riskClass: changeSet.riskClass,
        target: changeSet.serverName,
        context: changeSet.context,
        previewHash: changeSet.hash,
        summary: summaryOf(changeSet),
        link: serverLink(changeSet.serverId),
      },
      origin,
      signal,
    );
  } catch (error) {
    // A declined prompt used the preview up: register it again while the change set is valid.
    if (changeSets.has(params.changeSetId)) register(mock, changeSet);
    throw error;
  }
  if (!changeSets.delete(params.changeSetId))
    throw stale(changeSet.riskClass, changeSet.serverName, 'missing');
  return { jobId: startJob(mock, change, origin) };
}

export function discardChange(mock: MockState, changeSetId: string): void {
  deployStore(mock).changeSets.delete(changeSetId);
}
