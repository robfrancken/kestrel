import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

import {
  isSuiteError,
  PREVIEW_TTL_MS,
  suiteError,
  type DeployCiAction,
  type DeployCiPlan,
  type DeployCiProvider,
  type DeployCiStatus,
  type DeployCiTimelineData,
  type Server,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { Protection } from '#core/runtime/protection';
import type { Logger, OriginPort } from '#core/services';
import type { AppStore } from '#core/store/types';
import type { TimelineService } from '#core/timeline/service';
import { summaryLine } from '#core/timeline/text';
import { serverLink, stale } from '../changes/plan';
import { recipeApproved, recipeUse } from '../recipe-approval';
import { refusal } from '../refusals';
import { withSession } from '#core/servers/remote';
import { onOneServer, rungInfo, type UsableTarget } from '../targets';
import { blobOf, installedFingerprint, readAll, scriptsOf, stateOf, workflowOf } from './environment';
import { ciKeyPair, fingerprintOf } from './keys';
import { writeCi, writeCiJump } from './remote';
import { CI_VARIABLE, ciComment, ciJumpKeyLine, ciKeyLine, workflowPath } from './render';
import { blocked, jumpsOf, loginKey } from './routes';
import { workflowState, writeWorkflowFile } from './workflow-file';

// deploy.ci.* (deploy Phase 4 plan §3.6; DEPLOY-43, review focus 6): push-to-deploy through the user's own CI. A plan
// renders the deploy script from the approved recipe (the same stage library a deploy runs), the key line whose forced
// command runs only that script, and the workflow, and makes a new key pair in the core's memory for install and
// rotate. Apply walks the `deploy` rung for that plan's hash, writes the script and the line in the deploy user's own
// session (~/.ssh/authorized_keys: sshd reads it on a Server {brand} provisioned too, and the provisioning `user`
// module keeps root's keys file to the profile's keys), then hands the private key to main.copySecret, its only way
// out, and drops it. It is never in a result, a record, a log or a file. The workflow file goes into the Project folder
// only through writeWorkflow, for the text the user saw, never over a file {brand} didn't write, never through a link.
// Each apply leaves a `ciKey` timeline entry (2.41.0, the review of #411) with the public fingerprint of the key it put
// on the Server, or for a revoke of the one it took away, as the plan read it.
//
// 2.69.0 (brief 2026-11-14, B3): the workflow is GitHub's or GitLab's (`provider`). A plan covers every Server of the
// environment, one key for all: on several, each Server's script takes `<sha> <stage>` and only the migrate Server's
// migrates, and the workflow deploys them stage by stage as the app does. It covers every jump host login on their
// routes too: each gets a line, written in that login's own session, that only opens tunnels to the hosts it leads to.

type OnServer = { projectId: string; environmentKey: string; serverId?: string; provider?: DeployCiProvider };

export interface DeployCiDeps {
  /** The environment as it deploys, on every one of its Servers. */
  target(params: OnServer): Promise<UsableTarget>;
  store: Pick<AppStore, 'servers' | 'programApprovals'>;
  protection: Pick<Protection, 'registerPreview' | 'requireApproval' | 'effective'>;
  open(serverId: string, origin: OriginPort, signal: AbortSignal): Promise<SshSession>;
  /** A session that ends at the Server's jump host `hop`, as that hop's own login. */
  openHop(serverId: string, hop: number, origin: OriginPort, signal: AbortSignal): Promise<SshSession>;
  /** main.copySecret: whether main's clipboard took the private key. */
  copySecret(secret: string, signal: AbortSignal): Promise<boolean>;
  timeline: Pick<TimelineService, 'append'>;
  logger: Pick<Logger, 'warn'>;
  now?: () => Date;
}

export interface DeployCi {
  status(params: OnServer, origin: OriginPort, signal: AbortSignal): Promise<DeployCiStatus>;
  plan(
    params: OnServer & { action: DeployCiAction },
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<DeployCiPlan>;
  apply(
    planId: string,
    hash: string,
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<{ fingerprint: string | null; copied: boolean; jobId: string | null }>;
  discard(planId: string): void;
  writeWorkflow(
    params: OnServer & { hash: string },
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<{ path: string }>;
}

/**
 * A plan in core memory: what was shown, what the Server must still be, and the private key until apply, a discard or
 * the plan's expiry, whichever comes first (`drop`, review of #411).
 */
interface HeldPlan {
  plan: DeployCiPlan;
  label: string;
  /** For a revoke, the fingerprint of the key it takes away, as the plan read it. */
  revoked: string | null;
  /** Each Server's address, login and route as the plan read them, by id. */
  bindings: Map<string, string>;
  privateKey: string | null;
  expiry: ReturnType<typeof setTimeout> | null;
}

function drop(held: HeldPlan): void {
  if (held.expiry !== null) clearTimeout(held.expiry);
  held.expiry = null;
  held.privateKey = null;
}

const PLANS_MAX = 20;
const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

const serverOf = (store: DeployCiDeps['store'], serverId: string): Server => {
  const server = store.servers.get(serverId);
  if (!server) throw suiteError('NOT_FOUND', `Server ${serverId} not found`);
  return server;
};

/** What a plan binds of a Server: where its line goes, and the route to it. */
const bindingOf = (server: Server): string =>
  JSON.stringify([server.host, server.port, server.user, server.jumpHosts]);

export function createDeployCi(deps: DeployCiDeps): DeployCi {
  const { store, protection, now = () => new Date() } = deps;
  const plans = new Map<string, HeldPlan>();
  const summaryOf = (plan: DeployCiPlan, label: string) => `push-to-deploy ${plan.action} · ${label}`;
  const register = (held: HeldPlan) =>
    protection.registerPreview({
      applet: 'deploy',
      riskClass: 'deploy',
      target: held.label,
      payloadHash: held.plan.hash,
      summary: summaryOf(held.plan, held.label),
    });
  const forget = (planId: string) => {
    const held = plans.get(planId);
    if (held) drop(held);
    plans.delete(planId);
  };
  const keep = (held: HeldPlan) => {
    const at = now().getTime();
    for (const [id, other] of plans) if (Date.parse(other.plan.expiresAt) < at) forget(id);
    while (plans.size >= PLANS_MAX) forget(plans.keys().next().value as string);
    plans.set(held.plan.planId, held);
    if (held.privateKey === null) return;
    held.expiry = setTimeout(() => drop(held), Math.max(0, Date.parse(held.plan.expiresAt) - at));
    held.expiry.unref?.();
  };
  /** The environment on all its Servers (the migrate one first), and their records. */
  const resolve = async (params: OnServer) => {
    const target = await deps.target(params);
    return { target, servers: target.servers.map((server) => serverOf(store, server.id)) };
  };
  const notInstalled = (target: UsableTarget) =>
    refusal(
      'INVALID_INPUT',
      'ciNotInstalled',
      `Push-to-deploy isn’t set up for ${target.environment.name}`,
      'Set it up first: its key and script go on the Servers before the workflow.',
    );
  const needsDirectSsh = (target: UsableTarget) =>
    refusal(
      'INVALID_INPUT',
      'ciNeedsDirectSsh',
      `A jump host on the way to ${target.environment.name} is saved by its ssh config name alone, which the CI can’t take`,
      'Save the jump host with its host, port and login, then set up push-to-deploy.',
    );

  /** The applied plan's timeline entries, one per Server: the action and a public fingerprint, never a line or script. */
  const record = (plan: DeployCiPlan, label: string, revoked: string | null): void => {
    for (const { serverId } of plan.servers) {
      const data: DeployCiTimelineData = {
        serverId,
        action: plan.action,
        fingerprint: plan.fingerprint ?? revoked,
      };
      try {
        deps.timeline.append({
          projectId: plan.projectId,
          environmentKey: plan.environmentKey,
          applet: 'deploy',
          kind: 'ciKey',
          outcome: 'ok',
          summary: summaryLine(summaryOf(plan, label)),
          targetRef: serverId,
          rung: plan.rung.rung,
          rungSource: plan.rung.source,
          link: serverLink(serverId),
          data: { ...data },
        });
      } catch (error) {
        // The Project may have gone meanwhile: recording never fails an apply that changed the Servers.
        deps.logger.warn('Recording a push-to-deploy key change failed', {
          code: isSuiteError(error) ? error.code : undefined,
        });
      }
    }
  };

  return {
    async status(params, origin, signal) {
      const { target, servers } = await resolve(params);
      const asked = onOneServer(target, params.serverId).server.id;
      const provider = params.provider ?? 'github';
      const reads = await readAll(deps, servers, target.environment.key, origin, signal);
      const rendered = workflowOf(target, provider, reads);
      const relative = workflowPath(provider, target.environment.key);
      let expected: string[] = [];
      try {
        expected = scriptsOf(target);
      } catch {
        // A recipe push-to-deploy can't run: whatever is installed is stale.
      }
      // One key for every Server and jump host: the migrate Server's, as its line has it.
      const blob = blobOf(reads.servers[0]?.read.keyLine ?? '');
      const fingerprint = blob === null ? null : fingerprintOf(blob);
      const serverStatus = reads.servers.map(({ server, read }, i) => ({
        serverId: server.id,
        // A line someone changed, or more than one, is stale: never none, so it is never left on the Server unseen.
        state: stateOf(
          read,
          read.script !== null && read.script === expected[i] && installedFingerprint(read) === fingerprint,
        ),
        fingerprint: installedFingerprint(read),
        keyPlace: read.keyLines.length === 0 ? null : ('home' as const),
      }));
      const jumpStatus = reads.jumps.map(({ jump, read }) => {
        const line =
          blob === null ? null : ciJumpKeyLine(target.environment.key, `ssh-ed25519 ${blob}`, jump.ends);
        return {
          host: jump.host,
          port: jump.port,
          user: jump.user,
          state: stateOf(read, read.keyLine !== null && read.keyLine === line),
          fingerprint: installedFingerprint(read),
          keyPlace: read.keyLines.length === 0 ? null : ('jump' as const),
        };
      });
      const { serverId, ...mine } = serverStatus.find((s) => s.serverId === asked) ?? serverStatus[0]!;
      return {
        projectId: target.project.id,
        environmentKey: target.environment.key,
        serverId,
        ...mine,
        workflow: {
          path: relative,
          state: await workflowState(
            path.join(target.project.rootPath, relative),
            target.environment.key,
            rendered,
          ),
          text: rendered,
          hash: sha256(rendered),
        },
        ciVariable: CI_VARIABLE,
        problems: blocked(servers) ? ['ciNeedsDirectSsh'] : [],
        provider,
        servers: serverStatus,
        jumps: jumpStatus,
      };
    },

    async plan(params, origin, signal) {
      const { target, servers } = await resolve(params);
      onOneServer(target, params.serverId);
      if (blocked(servers)) throw needsDirectSsh(target);
      const provider = params.provider ?? 'github';
      const revoke = params.action === 'revoke';
      const scripts = revoke ? null : scriptsOf(target);
      if (!revoke && !recipeApproved(store, recipeUse(target)))
        throw refusal(
          'DEPLOY_TARGET_INVALID',
          'recipeNotApproved',
          `This machine hasn’t allowed ${target.environment.name}’s recipe`,
          'Approve the recipe, then set up push-to-deploy.',
        );
      const environmentKey = target.environment.key;
      const reads = await readAll(deps, servers, environmentKey, origin, signal);
      const lines = [...reads.servers, ...reads.jumps].flatMap(({ read }) => read.keyLines);
      if (params.action !== 'install' && lines.length === 0) throw notInstalled(target);
      const workflow = revoke ? null : workflowOf(target, provider, reads);
      const pair = revoke ? null : ciKeyPair(ciComment(environmentKey));
      const planServers = reads.servers.map(({ server, read }, i) => ({
        serverId: server.id,
        script: scripts?.[i] ?? null,
        keyLine: pair === null ? null : ciKeyLine(read.home, environmentKey, pair.publicKey),
        keyPlace: 'home' as const,
        migrate: i === 0,
      }));
      const planJumps = reads.jumps.map(({ jump }) => ({
        host: jump.host,
        port: jump.port,
        user: jump.user,
        keyLine: pair === null ? null : ciJumpKeyLine(environmentKey, pair.publicKey, jump.ends),
        keyPlace: 'jump' as const,
      }));
      const [first] = planServers;
      const created = now();
      const facts = {
        projectId: target.project.id,
        environmentKey,
        serverId: first!.serverId,
        action: params.action,
        script: first!.script,
        keyLine: first!.keyLine,
        fingerprint: pair?.fingerprint ?? null,
        keyPlace: first!.keyPlace,
        workflow:
          workflow === null
            ? null
            : { path: workflowPath(provider, environmentKey), text: workflow, hash: sha256(workflow) },
        riskClass: 'deploy' as const,
        createdAt: created.toISOString(),
        provider,
        servers: planServers,
        jumps: planJumps,
      };
      const plan: DeployCiPlan = {
        planId: `ci_${randomUUID()}`,
        ...facts,
        rung: await rungInfo(protection, target.project.id, environmentKey),
        warnings: reads.servers.some(({ read }) => read.sudo) ? ['deployUserSudo'] : [],
        hash: sha256(JSON.stringify({ applet: 'deploy', ...facts })),
        expiresAt: new Date(created.getTime() + PREVIEW_TTL_MS).toISOString(),
      };
      const held: HeldPlan = {
        plan,
        label: target.label,
        revoked: revoke ? installedFingerprint(reads.servers[0]!.read) : null,
        bindings: new Map(servers.map((server) => [server.id, bindingOf(server)])),
        privateKey: pair?.privateKey ?? null,
        expiry: null,
      };
      keep(held);
      register(held);
      return structuredClone(plan);
    },

    async apply(planId, hash, origin, signal) {
      const held = plans.get(planId);
      if (!held) throw stale('deploy', planId, 'missing');
      const { plan, label } = held;
      if (hash !== plan.hash) throw stale('deploy', label, 'mismatch');
      // Past its expiry, or its key already dropped at it (whatever this clock says), the plan is spent.
      if (
        now().getTime() > Date.parse(plan.expiresAt) ||
        (plan.action !== 'revoke' && held.privateKey === null)
      ) {
        forget(planId);
        throw stale('deploy', label, 'expired');
      }
      // Every Server the plan read, still: the same address, login and route (so each line goes where the plan said).
      for (const [serverId, binding] of held.bindings) {
        const server = store.servers.get(serverId);
        if (!server || bindingOf(server) !== binding) throw stale('deploy', label, 'mismatch');
      }
      try {
        await protection.requireApproval(
          {
            applet: 'deploy',
            riskClass: 'deploy',
            target: label,
            context: { projectId: plan.projectId, environmentKey: plan.environmentKey },
            previewHash: plan.hash,
            summary: summaryOf(plan, label),
            link: serverLink(plan.serverId),
            atLeast: plan.rung.rung,
          },
          origin,
          signal,
        );
      } catch (error) {
        // A declined prompt used the preview up: register it again while the plan is valid.
        if (plans.get(planId) === held && now().getTime() <= Date.parse(plan.expiresAt)) register(held);
        throw error;
      }
      // Each plan applies once: another apply, or a discard, may have taken it while the prompt was open.
      if (plans.get(planId) !== held) throw stale('deploy', label, 'missing');
      const secret = held.privateKey;
      forget(planId);
      // The key went at the expiry while the prompt was open: no line goes on a Server without its key in hand.
      if (plan.action !== 'revoke' && secret === null) throw stale('deploy', label, 'expired');
      for (const { serverId, keyLine, script } of plan.servers)
        await withSession(
          () => deps.open(serverId, origin, signal),
          (session) =>
            writeCi(
              session,
              plan.environmentKey,
              keyLine === null || script === null ? null : { keyLine, script },
              signal,
            ),
        );
      const jumps = jumpsOf(plan.servers.map(({ serverId }) => serverOf(store, serverId)));
      for (const { host, port, user, keyLine } of plan.jumps) {
        const jump = jumps.find((j) => loginKey(j) === loginKey({ host, port, user }));
        if (!jump) throw stale('deploy', label, 'mismatch');
        await withSession(
          () => deps.openHop(jump.via.serverId, jump.via.hop, origin, signal),
          (session) => writeCiJump(session, plan.environmentKey, keyLine, signal),
        );
      }
      record(plan, label, held.revoked);
      const copied = secret === null ? false : await deps.copySecret(secret, signal).catch(() => false);
      return { fingerprint: plan.fingerprint, copied, jobId: null };
    },

    discard(planId) {
      forget(planId);
    },

    async writeWorkflow(params, origin, signal) {
      const { target, servers } = await resolve(params);
      if (blocked(servers)) throw needsDirectSsh(target);
      const provider = params.provider ?? 'github';
      const reads = await readAll(deps, servers, target.environment.key, origin, signal);
      if (reads.servers.every(({ read }) => read.keyLines.length === 0)) throw notInstalled(target);
      const rendered = workflowOf(target, provider, reads);
      if (sha256(rendered) !== params.hash) throw stale('deploy', target.label, 'mismatch');
      const relative = workflowPath(provider, target.environment.key);
      await writeWorkflowFile(target.project.rootPath, relative, target.environment.key, rendered);
      return { path: relative };
    },
  };
}
