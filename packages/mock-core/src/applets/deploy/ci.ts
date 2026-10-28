import { brand } from '@suite/brand';
import {
  PREVIEW_TTL_MS,
  type DeployCiAction,
  type DeployCiPlan,
  type DeployCiStatus,
  type DeployCiTimelineData,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { sha256Hex } from '#mock-core/runtime/hash';
import { registerPreview, requireApproval } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { appendTimeline } from '#mock-core/runtime/timeline';
import { hostOf } from './areas-provision';
import { stale } from './changes';
import { serverLink } from './jobs';
import { machineOf, serverRecord } from './machine';
import { refusal } from './refusals';
import { deployStore } from './store';
import { rungInfo, serverOf, usableTarget, type UsableTarget } from './target';

// Push-to-deploy in the mock (deploy Phase 4 plan §3.6): a plan renders the deploy script, the forced-command key line
// and the workflow for one approval at the `deploy` rung; apply "hands" the private key to main's clipboard (the mock
// has no main, so it goes nowhere), keeps only the fingerprint, and leaves a `ciKey` timeline entry with it (for a
// revoke, the fingerprint of the key it took away). The workflow file is written only by deploy.ci.writeWorkflow, and
// only once the key is on the Server.

const exe = brand.executableName;

interface Params {
  projectId: string;
  environmentKey: string;
  serverId?: string | undefined;
}

const keyOf = (target: UsableTarget, serverId: string) =>
  `${target.project.id}\u0000${target.environment.key}\u0000${serverId}`;
const workflowPath = (environmentKey: string) => `.github/workflows/${exe}-deploy-${environmentKey}.yml`;
const ciVariable = `${exe.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_DEPLOY_KEY`;
const recipeHashOf = (target: UsableTarget) => sha256Hex(JSON.stringify(target.recipe));

function resolveTarget(mock: MockState, params: Params) {
  const target = usableTarget(mock, params.projectId, params.environmentKey);
  const server = serverOf(target, params.serverId);
  const host = hostOf(mock, server);
  const home = machineOf(mock, server.id).home;
  return {
    target,
    server,
    home,
    keyPlace: host.profile === null ? ('home' as const) : ('managed' as const),
    sudo: host.users.get(server.user)?.sudo === true,
  };
}

export async function ciStatus(mock: MockState, params: Params): Promise<DeployCiStatus> {
  const { target, server, keyPlace } = resolveTarget(mock, params);
  const text = workflow(target, server.host, server.user);
  const key = deployStore(mock).ciKeys.get(keyOf(target, server.id));
  const fresh = key !== undefined && key.recipeHash === (await recipeHashOf(target));
  return {
    projectId: target.project.id,
    environmentKey: target.environment.key,
    serverId: server.id,
    state: key === undefined ? 'none' : fresh ? 'installed' : 'stale',
    fingerprint: key?.fingerprint ?? null,
    keyPlace: key === undefined ? null : keyPlace,
    workflow: {
      path: workflowPath(target.environment.key),
      state: !key?.workflowWritten ? 'absent' : fresh ? 'ours' : 'stale',
      text,
      hash: await sha256Hex(text),
    },
    ciVariable,
    problems: server.jumpHosts.length > 0 ? ['ciNeedsDirectSsh'] : [],
  };
}

function script(target: UsableTarget): string {
  return [
    '#!/usr/bin/env bash',
    'set -Eeuo pipefail',
    `# ${brand.name} push-to-deploy for ${target.project.name} · ${target.environment.name}: deploys one commit of ${target.branch}.`,
    'sha="${SSH_ORIGINAL_COMMAND:-}"',
    '[[ "$sha" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]] || { echo "Send a full commit SHA" >&2; exit 2; }',
    `git -C "${target.settings.path}/repo" fetch --quiet origin '${target.branch}'`,
    `git -C "${target.settings.path}/repo" merge-base --is-ancestor "$sha" 'origin/${target.branch}' || { echo "Not on ${target.branch}" >&2; exit 2; }`,
    '# … the same stage script a deploy from the app runs …',
    '',
  ].join('\n');
}

function workflow(target: UsableTarget, host: string, user: string): string {
  return [
    `# Written by ${brand.name}: deploys ${target.environment.name} on each push to ${target.branch}.`,
    `name: Deploy ${target.environment.key}`,
    'on:',
    '  push:',
    `    branches: [${target.branch}]`,
    'jobs:',
    '  deploy:',
    '    runs-on: ubuntu-latest',
    `    environment: ${target.environment.key}`,
    '    steps:',
    '      - run: |',
    '          install -m 600 /dev/null key',
    `          printf '%s\\n' "\${{ secrets.${ciVariable} }}" > key`,
    `          printf '%s\\n' '${host} ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKeyPinnedHere' > known_hosts`,
    `          ssh -i key -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=known_hosts ${user}@${host} "$GITHUB_SHA"`,
    '',
  ].join('\n');
}

export async function planCi(
  mock: MockState,
  params: Params & { action: DeployCiAction },
): Promise<DeployCiPlan> {
  const { target, server, home, keyPlace, sudo } = resolveTarget(mock, params);
  if (server.jumpHosts.length > 0)
    throw refusal(
      'INVALID_INPUT',
      'ciNeedsDirectSsh',
      `${server.name} is behind a jump host, which CI can’t take`,
    );
  const installed = deployStore(mock).ciKeys.get(keyOf(target, server.id));
  if (params.action !== 'install' && !installed)
    throw refusal('INVALID_INPUT', 'ciNotInstalled', 'Push-to-deploy isn’t set up for this environment');
  const planId = `ci_${mock.id()}`;
  const revoke = params.action === 'revoke';
  const blob = (await sha256Hex(`${planId}:key`)).slice(0, 43);
  const keyLine = revoke
    ? null
    : `command="${home}/.${exe}/ci/deploy-${target.environment.key}.sh",no-port-forwarding,no-agent-forwarding,` +
      `no-X11-forwarding,no-pty,no-user-rc ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${blob} ${exe}-ci-${target.environment.key}`;
  const fingerprint = revoke ? null : `SHA256:${(await sha256Hex(`${planId}:fingerprint`)).slice(0, 43)}`;
  const createdAt = mock.iso();
  const text = workflow(target, server.host, server.user);
  const facts = {
    projectId: target.project.id,
    environmentKey: target.environment.key,
    serverId: server.id,
    action: params.action,
    script: revoke ? null : script(target),
    keyLine,
    fingerprint,
    keyPlace,
    workflow: revoke
      ? null
      : { path: workflowPath(target.environment.key), text, hash: await sha256Hex(text) },
    riskClass: 'deploy' as const,
    createdAt,
  };
  const plan: DeployCiPlan = {
    planId,
    ...facts,
    rung: rungInfo(mock, target.project.id, target.environment.key),
    warnings: sudo ? ['deployUserSudo'] : [],
    hash: await sha256Hex(JSON.stringify({ applet: 'deploy', ...facts })),
    expiresAt: new Date(Date.parse(createdAt) + PREVIEW_TTL_MS).toISOString(),
  };
  deployStore(mock).ciPlans.set(planId, {
    plan,
    privateKey: revoke
      ? null
      : `-----BEGIN OPENSSH PRIVATE KEY-----\n${blob}\n-----END OPENSSH PRIVATE KEY-----\n`,
    recipeHash: await recipeHashOf(target),
  });
  registerPreview(mock, {
    applet: 'deploy',
    riskClass: 'deploy',
    target: server.name,
    payloadHash: plan.hash,
    summary: `push-to-deploy ${params.action} · ${server.name} · ${target.environment.name}`,
  });
  return structuredClone(plan);
}

export async function applyCi(
  mock: MockState,
  params: { planId: string; hash: string },
  origin: OriginPort,
  signal: AbortSignal,
): Promise<{ fingerprint: string | null; copied: boolean; jobId: string | null }> {
  const { ciPlans, ciKeys } = deployStore(mock);
  const record = ciPlans.get(params.planId);
  if (!record) throw stale('deploy', params.planId, 'missing');
  const { plan } = record;
  if (params.hash !== plan.hash) throw stale('deploy', plan.serverId, 'mismatch');
  if (mock.now().getTime() > Date.parse(plan.expiresAt)) {
    ciPlans.delete(params.planId);
    throw stale('deploy', plan.serverId, 'expired');
  }
  await requireApproval(
    mock,
    {
      applet: 'deploy',
      riskClass: 'deploy',
      target: serverRecord(mock, plan.serverId).name,
      context: { projectId: plan.projectId, environmentKey: plan.environmentKey },
      previewHash: plan.hash,
      summary: `push-to-deploy ${plan.action}`,
      link: serverLink(plan.serverId),
    },
    origin,
    signal,
  );
  ciPlans.delete(params.planId);
  const key = `${plan.projectId}\u0000${plan.environmentKey}\u0000${plan.serverId}`;
  recordKeyChange(mock, plan, plan.fingerprint ?? ciKeys.get(key)?.fingerprint ?? null);
  if (plan.action === 'revoke') {
    ciKeys.delete(key);
    return { fingerprint: null, copied: false, jobId: null };
  }
  ciKeys.set(key, {
    fingerprint: plan.fingerprint!,
    keyPlace: plan.keyPlace,
    recipeHash: record.recipeHash,
    workflowWritten: ciKeys.get(key)?.workflowWritten ?? false,
  });
  // main.copySecret would take it here; the mock drops it, as the core does once it has.
  record.privateKey = null;
  return { fingerprint: plan.fingerprint, copied: true, jobId: null };
}

/** The applied plan's timeline entry, as the core's: the action and a public fingerprint, never the key line. */
function recordKeyChange(mock: MockState, plan: DeployCiPlan, fingerprint: string | null): void {
  const data: DeployCiTimelineData = { serverId: plan.serverId, action: plan.action, fingerprint };
  try {
    appendTimeline(mock, {
      projectId: plan.projectId,
      environmentKey: plan.environmentKey,
      applet: 'deploy',
      kind: 'ciKey',
      outcome: 'ok',
      summary: `push-to-deploy ${plan.action} · ${serverRecord(mock, plan.serverId).name}`,
      targetRef: plan.serverId,
      rung: plan.rung.rung,
      rungSource: plan.rung.source,
      link: serverLink(plan.serverId),
      data: { ...data },
    });
  } catch {
    // Recording never fails an apply (the Project may have gone meanwhile).
  }
}

export function discardCi(mock: MockState, planId: string): void {
  deployStore(mock).ciPlans.delete(planId);
}

/** deploy.ci.writeWorkflow: only the text the user saw (`hash`), once the key is on the Server. */
export async function writeWorkflow(
  mock: MockState,
  params: Params & { hash: string },
): Promise<{ path: string }> {
  const { target, server } = resolveTarget(mock, params);
  const key = deployStore(mock).ciKeys.get(keyOf(target, server.id));
  if (!key)
    throw refusal('INVALID_INPUT', 'ciNotInstalled', 'Set up push-to-deploy before writing its workflow');
  if ((await sha256Hex(workflow(target, server.host, server.user))) !== params.hash)
    throw stale('deploy', server.name, 'mismatch');
  key.workflowWritten = true;
  return { path: workflowPath(target.environment.key) };
}
