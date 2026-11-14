import { brand } from '@suite/brand';
import {
  PREVIEW_TTL_MS,
  type DeployCiAction,
  type DeployCiPlan,
  type DeployCiProvider,
  type DeployCiStatus,
  type DeployCiTimelineData,
  type Server,
  type SshHop,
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
import { deployStore, type CiKeyRecord } from './store';
import { rungInfo, serverOf, usableTarget, type UsableTarget } from './target';

// Push-to-deploy in the mock (deploy Phase 4 plan §3.6): a plan renders the deploy script, the forced-command key line
// and the workflow for one approval at the `deploy` rung; apply "hands" the private key to main's clipboard (the mock
// has no main, so it goes nowhere), keeps only the fingerprint, and leaves a `ciKey` timeline entry with it (for a
// revoke, the fingerprint of the key it took away). The workflow file is written only by deploy.ci.writeWorkflow, and
// only once the key is on the Server.
//
// 2.69.0: the workflow is GitHub's or GitLab's (`provider`); a plan covers every Server of the environment (the
// migrate one alone migrates, and the script takes `<sha> <stage>` on several) and every jump host login on their
// routes, whose line opens tunnels only to the ends it leads to.

const exe = brand.executableName;

interface Params {
  projectId: string;
  environmentKey: string;
  serverId?: string | undefined;
  provider?: DeployCiProvider | undefined;
}

/** A jump host login on the Servers' routes, with the ends (next hops or Servers) its line opens tunnels to. */
interface Jump {
  host: string;
  port: number;
  user: string;
  ends: string[];
}

const keyOf = (target: UsableTarget, serverId: string) =>
  `${target.project.id}\u0000${target.environment.key}\u0000${serverId}`;
const jumpKey = (jump: Pick<Jump, 'host' | 'port' | 'user'>) => `jump:${jump.user}@${jump.host}:${jump.port}`;
const workflowPath = (provider: DeployCiProvider, environmentKey: string) =>
  provider === 'gitlab'
    ? `.gitlab/ci/${exe}-deploy-${environmentKey}.yml`
    : `.github/workflows/${exe}-deploy-${environmentKey}.yml`;
const ciVariable = `${exe.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_DEPLOY_KEY`;
const recipeHashOf = (target: UsableTarget) => sha256Hex(JSON.stringify(target.recipe));
const endOf = (host: string, port: number) => (host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`);

/** A hop the CI can take: saved with its host and login, not by an ssh config alias alone. */
const loginOf = (hop: SshHop) =>
  hop.host !== null && hop.user !== null ? { host: hop.host, port: hop.port ?? 22, user: hop.user } : null;
const blocked = (servers: Server[]) => servers.some((s) => s.jumpHosts.some((hop) => loginOf(hop) === null));

/** Every jump host login on the Servers' routes, in route order, each once. */
function jumpsOf(servers: Server[]): Jump[] {
  const jumps = new Map<string, Jump>();
  for (const server of servers)
    server.jumpHosts.forEach((hop, i) => {
      const login = loginOf(hop);
      const next = i + 1 < server.jumpHosts.length ? loginOf(server.jumpHosts[i + 1]!) : server;
      if (login === null || next === null) return;
      const jump = jumps.get(jumpKey(login)) ?? { ...login, ends: [] };
      const end = endOf(next.host, next.port);
      if (!jump.ends.includes(end)) jump.ends.push(end);
      jumps.set(jumpKey(login), jump);
    });
  return [...jumps.values()];
}

function resolveTarget(mock: MockState, params: Params) {
  const target = usableTarget(mock, params.projectId, params.environmentKey);
  const server = serverOf(target, params.serverId);
  const placeOf = (s: Server) =>
    hostOf(mock, s).profile === null ? ('home' as const) : ('managed' as const);
  return {
    target,
    server,
    provider: params.provider ?? ('github' as const),
    placeOf,
    homeOf: (s: Server) => machineOf(mock, s.id).home,
    sudo: target.servers.some((s) => hostOf(mock, s).users.get(s.user)?.sudo === true),
  };
}

export async function ciStatus(mock: MockState, params: Params): Promise<DeployCiStatus> {
  const { target, server, provider, placeOf } = resolveTarget(mock, params);
  const text = workflow(target, provider);
  const { ciKeys } = deployStore(mock);
  const recipeHash = await recipeHashOf(target);
  const stateOf = (key: CiKeyRecord | undefined) =>
    key === undefined
      ? ('none' as const)
      : key.recipeHash === recipeHash
        ? ('installed' as const)
        : ('stale' as const);
  const serverStatus = (s: Server) => {
    const key = ciKeys.get(keyOf(target, s.id));
    return {
      serverId: s.id,
      state: stateOf(key),
      fingerprint: key?.fingerprint ?? null,
      keyPlace: key === undefined ? null : placeOf(s),
    };
  };
  const asked = serverStatus(server);
  const key = ciKeys.get(keyOf(target, target.server.id));
  return {
    projectId: target.project.id,
    environmentKey: target.environment.key,
    ...asked,
    workflow: {
      path: workflowPath(provider, target.environment.key),
      state: !key?.workflowWritten ? 'absent' : stateOf(key) === 'installed' ? 'ours' : 'stale',
      text,
      hash: await sha256Hex(text),
    },
    ciVariable,
    problems: blocked(target.servers) ? ['ciNeedsDirectSsh'] : [],
    provider,
    servers: target.servers.map(serverStatus),
    jumps: jumpsOf(target.servers).map(({ host, port, user }) => {
      const jump = ciKeys.get(keyOf(target, jumpKey({ host, port, user })));
      return {
        host,
        port,
        user,
        state: stateOf(jump),
        fingerprint: jump?.fingerprint ?? null,
        keyPlace: jump === undefined ? null : ('jump' as const),
      };
    }),
  };
}

/** The forced command's script; on several Servers it takes `<sha> <stage>`, and only the migrate one migrates. */
function script(target: UsableTarget, migrate: boolean): string {
  const several = target.servers.length > 1;
  return [
    '#!/usr/bin/env bash',
    'set -Eeuo pipefail',
    `# ${brand.name} push-to-deploy for ${target.project.name} · ${target.environment.name}: deploys one commit of ${target.branch}.`,
    several
      ? '[[ "${SSH_ORIGINAL_COMMAND:-}" =~ ^([0-9a-f]{40})\\ (prepare|preswitch|switch|abort)$ ]] || { echo "Send a full commit SHA and a stage" >&2; exit 2; }'
      : '[[ "${SSH_ORIGINAL_COMMAND:-}" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]] || { echo "Send a full commit SHA" >&2; exit 2; }',
    `git -C "${target.settings.path}/repo" fetch --quiet origin '${target.branch}'`,
    `# … the same stage script a deploy from the app runs${migrate ? ', migrations included' : ', without the migrations'} …`,
    '',
  ].join('\n');
}

/** The ssh line to one Server, through its jump hosts, sending `input`. */
function sshTo(server: Server, input: string, key: string): string {
  const hops = server.jumpHosts.flatMap((hop) => {
    const login = loginOf(hop);
    return login === null ? [] : [`${login.user}@${endOf(login.host, login.port)}`];
  });
  const jump = hops.length === 0 ? '' : ` -J ${hops.join(',')}`;
  return `ssh -i ${key} -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=known_hosts${jump} -p ${server.port} ${server.user}@${server.host} ${input}`;
}

function deployLines(target: UsableTarget, sha: string, key: string): string[] {
  if (target.servers.length === 1) return [sshTo(target.server, `"${sha}"`, key)];
  const stage = (name: string) => target.servers.map((s) => sshTo(s, `"${sha} ${name}"`, key));
  return [...stage('prepare'), ...stage('preswitch'), ...stage('switch')];
}

function workflow(target: UsableTarget, provider: DeployCiProvider): string {
  const pinned = `printf '%s\\n' '${target.server.host} ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKeyPinnedHere' > known_hosts`;
  if (provider === 'gitlab')
    return [
      `# Written by ${brand.name}: deploys ${target.environment.name} on each push to ${target.branch}.`,
      `${exe}-deploy-${target.environment.key}:`,
      '  image: alpine:3.22',
      `  environment: ${target.environment.key}`,
      `  resource_group: ${exe}-deploy-${target.environment.key}`,
      '  rules:',
      `    - if: $CI_COMMIT_BRANCH == "${target.branch}"`,
      '  script:',
      '    - apk add --no-cache openssh-client',
      `    - ${pinned}`,
      ...deployLines(target, '$CI_COMMIT_SHA', `"$${ciVariable}"`).map((line) => `    - ${line}`),
      '',
    ].join('\n');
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
    `          ${pinned}`,
    ...deployLines(target, '$GITHUB_SHA', 'key').map((line) => `          ${line}`),
    '',
  ].join('\n');
}

export async function planCi(
  mock: MockState,
  params: Params & { action: DeployCiAction },
): Promise<DeployCiPlan> {
  const { target, provider, placeOf, homeOf, sudo } = resolveTarget(mock, params);
  if (blocked(target.servers))
    throw refusal(
      'INVALID_INPUT',
      'ciNeedsDirectSsh',
      `A jump host on the way to ${target.environment.name} is saved by its ssh config name alone, which CI can’t take`,
    );
  const { ciKeys } = deployStore(mock);
  const installed = target.servers.some((s) => ciKeys.has(keyOf(target, s.id)));
  if (params.action !== 'install' && !installed)
    throw refusal('INVALID_INPUT', 'ciNotInstalled', 'Push-to-deploy isn’t set up for this environment');
  const planId = `ci_${mock.id()}`;
  const revoke = params.action === 'revoke';
  const blob = (await sha256Hex(`${planId}:key`)).slice(0, 43);
  const publicKey = `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${blob}`;
  const keyLineOf = (s: Server) =>
    revoke
      ? null
      : `command="${homeOf(s)}/.${exe}/ci/deploy-${target.environment.key}.sh",no-port-forwarding,no-agent-forwarding,` +
        `no-X11-forwarding,no-pty,no-user-rc ${publicKey} ${exe}-ci-${target.environment.key}`;
  const fingerprint = revoke ? null : `SHA256:${(await sha256Hex(`${planId}:fingerprint`)).slice(0, 43)}`;
  const createdAt = mock.iso();
  const text = workflow(target, provider);
  const servers = target.servers.map((s, i) => ({
    serverId: s.id,
    script: revoke ? null : script(target, i === 0),
    keyLine: keyLineOf(s),
    keyPlace: placeOf(s),
    migrate: i === 0,
  }));
  const [first] = servers;
  const facts = {
    projectId: target.project.id,
    environmentKey: target.environment.key,
    serverId: first!.serverId,
    action: params.action,
    script: first!.script,
    keyLine: first!.keyLine,
    fingerprint,
    keyPlace: first!.keyPlace,
    workflow: revoke
      ? null
      : { path: workflowPath(provider, target.environment.key), text, hash: await sha256Hex(text) },
    riskClass: 'deploy' as const,
    createdAt,
    provider,
    servers,
    jumps: jumpsOf(target.servers).map(({ host, port, user, ends }) => ({
      host,
      port,
      user,
      keyLine: revoke
        ? null
        : `restrict,port-forwarding,${ends.map((end) => `permitopen="${end}",`).join('')}command="/bin/false" ` +
          `${publicKey} ${exe}-cijump-${target.environment.key}`,
      keyPlace: 'jump' as const,
    })),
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
    label: target.label,
  });
  registerPreview(mock, {
    applet: 'deploy',
    riskClass: 'deploy',
    target: target.label,
    payloadHash: plan.hash,
    summary: `push-to-deploy ${params.action} · ${target.label} · ${target.environment.name}`,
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
      target: record.label,
      context: { projectId: plan.projectId, environmentKey: plan.environmentKey },
      previewHash: plan.hash,
      summary: `push-to-deploy ${plan.action}`,
      link: serverLink(plan.serverId),
    },
    origin,
    signal,
  );
  ciPlans.delete(params.planId);
  const keyed = (id: string) => `${plan.projectId}\u0000${plan.environmentKey}\u0000${id}`;
  const places = [
    ...plan.servers.map((s) => ({ id: s.serverId, keyPlace: s.keyPlace })),
    ...plan.jumps.map((j) => ({ id: jumpKey(j), keyPlace: j.keyPlace })),
  ];
  for (const s of plan.servers)
    recordKeyChange(
      mock,
      plan,
      s.serverId,
      plan.fingerprint ?? ciKeys.get(keyed(s.serverId))?.fingerprint ?? null,
    );
  if (plan.action === 'revoke') {
    for (const { id } of places) ciKeys.delete(keyed(id));
    return { fingerprint: null, copied: false, jobId: null };
  }
  for (const { id, keyPlace } of places)
    ciKeys.set(keyed(id), {
      fingerprint: plan.fingerprint!,
      keyPlace,
      recipeHash: record.recipeHash,
      workflowWritten: ciKeys.get(keyed(id))?.workflowWritten ?? false,
    });
  // main.copySecret would take it here; the mock drops it, as the core does once it has.
  record.privateKey = null;
  return { fingerprint: plan.fingerprint, copied: true, jobId: null };
}

/** The applied plan's timeline entry, as the core's: the action and a public fingerprint, never the key line. */
function recordKeyChange(
  mock: MockState,
  plan: DeployCiPlan,
  serverId: string,
  fingerprint: string | null,
): void {
  const data: DeployCiTimelineData = { serverId, action: plan.action, fingerprint };
  try {
    appendTimeline(mock, {
      projectId: plan.projectId,
      environmentKey: plan.environmentKey,
      applet: 'deploy',
      kind: 'ciKey',
      outcome: 'ok',
      summary: `push-to-deploy ${plan.action} · ${serverRecord(mock, serverId).name}`,
      targetRef: serverId,
      rung: plan.rung.rung,
      rungSource: plan.rung.source,
      link: serverLink(serverId),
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
  const { target, provider } = resolveTarget(mock, params);
  const key = deployStore(mock).ciKeys.get(keyOf(target, target.server.id));
  if (!key)
    throw refusal('INVALID_INPUT', 'ciNotInstalled', 'Set up push-to-deploy before writing its workflow');
  if ((await sha256Hex(workflow(target, provider))) !== params.hash)
    throw stale('deploy', target.label, 'mismatch');
  key.workflowWritten = true;
  return { path: workflowPath(provider, target.environment.key) };
}
