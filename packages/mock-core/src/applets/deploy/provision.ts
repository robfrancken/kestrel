import {
  isSameMachine,
  PREVIEW_TTL_MS,
  stricterRung,
  type ApprovalContext,
  type ProvisionContext,
  type ProvisionModulePlan,
  type ProvisionPlan,
  type ProvisionPrecondition,
  type ProvisionProfile,
  type ProvisionWarning,
  type Server,
  type ServerChangeSet,
} from '@suite/contracts';

import { sha256Hex } from '#mock-core/runtime/hash';
import { registerPreview } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { hostOf } from './areas-provision';
import { changeSetFor, rungFor } from './changes';
import { linkedEnvironments, machineOf, serverRecord } from './machine';
import { preconditions } from './provision-check';
import { modulesFor, plural } from './provision-modules';
import { refusal } from './refusals';
import { deployStore } from './store';

// Provisioning plans in the mock (deploy Phase 3 plan §3.3): refusals first, then each module's check
// (provision-modules.ts) and its change sets (the `provision` area's steps, and PHP, services and the firewall as the
// Server page plans them), one hash over them all, and one preview for the `provision` rung, raised to the highest
// rung of any change set. The run is provision-run.ts.

const REASONS: Record<ProvisionPrecondition['id'], Parameters<typeof refusal>[1]> = {
  os: 'unsupportedOs',
  systemd: 'noSystemd',
  apt: 'noApt',
  privilege: 'sudoRequired',
  login: 'keyLoginRequired',
};

const ZONES = new Set(['UTC', ...Intl.supportedValuesOf('timeZone')]);
/** The plan's context: a Project environment linked to this Server or another record of the same machine. */
function contextOf(mock: MockState, server: Server, context: ProvisionContext | undefined): ApprovalContext {
  if (context === undefined) return { tag: server.environment, name: server.name };
  const linked = [...mock.savedServers.values()]
    .filter((other) => other.id === server.id || isSameMachine(server, other))
    .some((other) =>
      linkedEnvironments(mock, other.id).some(
        (env) => env.projectId === context.projectId && env.environmentKey === context.environmentKey,
      ),
    );
  if (!linked) throw refusal('NOT_FOUND', 'notLinked', `${server.name} isn’t linked to that environment`);
  return { projectId: context.projectId, environmentKey: context.environmentKey };
}

export function summaryOf(plan: ProvisionPlan): string {
  const applied = plan.modules.filter((m) => m.state === 'apply');
  const sets = applied.reduce((total, m) => total + m.changeSets.length, 0);
  return `provision ${plan.serverName} · ${plural(applied.length, 'module')} · ${plural(sets, 'change set')}`;
}

export const register = (mock: MockState, plan: ProvisionPlan): void => {
  registerPreview(mock, {
    applet: 'deploy',
    riskClass: 'provision',
    target: plan.serverName,
    payloadHash: plan.hash,
    summary: summaryOf(plan),
  });
};

/** deploy.provision.plan: refusals first, then each module's change sets, one hash and one preview. */
export async function provisionPlan(
  mock: MockState,
  params: { serverId: string; profile: ProvisionProfile; context?: ProvisionContext },
): Promise<ProvisionPlan> {
  const server = serverRecord(mock, params.serverId);
  const machine = machineOf(mock, server.id);
  const host = hostOf(mock, server);
  const { profile } = params;
  const failed = preconditions(server, host, machine.privilege).find((p) => p.status === 'fail');
  if (failed) throw refusal('INVALID_INPUT', REASONS[failed.id], failed.detail, failed.hint ?? undefined);
  if (profile.authorizedKeys.length === 0)
    throw refusal(
      'INVALID_INPUT',
      'noAuthorizedKeys',
      'Choose at least one key that may log in as the deploy user',
    );
  if (profile.rootLogin === 'no' && server.user === 'root')
    throw refusal(
      'INVALID_INPUT',
      'rootLoginInUse',
      `${server.name} is provisioned as root: turning root login off would lock that login out`,
      'Keep root login by key, or provision as a sudo user.',
    );
  if ((host.users.get(profile.deployUser)?.uid ?? 1000) < 1000)
    throw refusal(
      'INVALID_INPUT',
      'deployUserSystem',
      `${profile.deployUser} is a system account on ${server.name}`,
    );
  if (!ZONES.has(profile.timezone))
    throw refusal(
      'INVALID_INPUT',
      'timezoneUnknown',
      `${server.name} doesn’t know the time zone ${profile.timezone}`,
    );
  const context = contextOf(mock, server, params.context);

  const modules: ProvisionModulePlan[] = [];
  // Each change set's effect on the fake Server, by its id: the run applies exactly these.
  const effects = new Map<string, () => void>();
  for (const module of modulesFor(mock, server, host, profile)) {
    const changeSets: ServerChangeSet[] = [];
    for (const request of module.requests) {
      const { changeSet, planned } = await changeSetFor(mock, server, request);
      changeSets.push(changeSet);
      effects.set(changeSet.changeSetId, planned.effect);
    }
    modules.push({ id: module.id, state: module.state, found: module.found, changeSets });
  }
  const sets = modules.flatMap((m) => m.changeSets);
  const own = rungFor(mock, context, 'provision');
  const rung = sets.reduce((highest, changeSet) => stricterRung(highest, changeSet.rung.rung), own.rung);
  const warnings: ProvisionWarning[] = [
    ...(host.users.get(profile.deployUser)?.sudo === true ? (['deployUserSudo'] as const) : []),
    ...(host.sshd.matchBlocks ? (['sshdMatchBlocks'] as const) : []),
    'passwordLoginOff',
    ...(profile.rootLogin === 'keys' ? (['rootKeyLoginStays'] as const) : []),
  ];
  const createdAt = mock.iso();
  const facts = {
    serverId: server.id,
    profile: structuredClone(profile),
    context,
    modules: modules.map((m) => ({
      id: m.id,
      state: m.state,
      changeSets: m.changeSets.map((c) => ({
        request: c.request,
        riskClass: c.riskClass,
        operations: c.operations,
      })),
    })),
    createdAt,
  };
  const plan: ProvisionPlan = {
    planId: `pp_${mock.id()}`,
    serverId: server.id,
    serverName: server.name,
    profile: structuredClone(profile),
    modules,
    riskClass: 'provision',
    rung: rung === own.rung ? own : { ...own, rung },
    context,
    hash: await sha256Hex(JSON.stringify({ applet: 'deploy', kind: 'provision', ...facts })),
    serverReaches: [...new Set(sets.flatMap((c) => c.serverReaches))],
    warnings,
    createdAt,
    expiresAt: new Date(Date.parse(createdAt) + PREVIEW_TTL_MS).toISOString(),
  };
  register(mock, plan);
  deployStore(mock).provisionPlans.set(plan.planId, { plan, effects });
  return structuredClone(plan);
}

export function discardProvision(mock: MockState, planId: string): void {
  deployStore(mock).provisionPlans.delete(planId);
}
