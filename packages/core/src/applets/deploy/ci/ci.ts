import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { brand } from '@suite/brand';
import {
  isSuiteError,
  PREVIEW_TTL_MS,
  suiteError,
  type DeployCiAction,
  type DeployCiPlan,
  type DeployCiStatus,
  type DeployCiTimelineData,
  type DeployCiWorkflowState,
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
import { buildCiScript } from '../runner/script';
import { onOneServer, rungInfo, type UsableTarget } from '../targets';
import { ciKeyPair, fingerprintOf } from './keys';
import { readCi, writeCi, type CiRead } from './remote';
import { CI_VARIABLE, ciComment, ciKeyLine, workflowHeader, workflowPath, workflowText } from './render';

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

type OnServer = { projectId: string; environmentKey: string; serverId?: string };

export interface DeployCiDeps {
  /** The environment as it deploys, on every one of its Servers. */
  target(params: OnServer): Promise<UsableTarget>;
  store: Pick<AppStore, 'servers' | 'programApprovals'>;
  protection: Pick<Protection, 'registerPreview' | 'requireApproval' | 'effective'>;
  open(serverId: string, origin: OriginPort, signal: AbortSignal): Promise<SshSession>;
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
  binding: Pick<Server, 'host' | 'port' | 'user'>;
  privateKey: string | null;
  expiry: ReturnType<typeof setTimeout> | null;
}

function drop(held: HeldPlan): void {
  if (held.expiry !== null) clearTimeout(held.expiry);
  held.expiry = null;
  held.privateKey = null;
}

/** The ed25519 key's blob in a key line, as it was found; null when it has none. */
const blobOf = (line: string): string | null =>
  / ssh-ed25519 ([A-Za-z0-9+/]+={0,2})(?: |$)/.exec(line)?.[1] ?? null;

/** The fingerprint of the key the Server has for the environment: its own line's, else the first that names it. */
function installedFingerprint(read: CiRead): string | null {
  const found = read.keyLine ?? read.keyLines[0] ?? null;
  const blob = found === null ? null : blobOf(found);
  return blob === null ? null : fingerprintOf(blob);
}

const PLANS_MAX = 20;
const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** The recipe the CI deploys: the releases strategy, fetched on the Server. */
function ciRecipe(target: UsableTarget) {
  const { strategy, repository, uploadFrom, ...rest } = target.recipe;
  if (strategy !== 'releases' || repository === null || uploadFrom !== undefined)
    throw refusal(
      'INVALID_INPUT',
      'noReleases',
      `Push-to-deploy deploys releases the Server fetches, and ${target.environment.name}’s recipe ${strategy === 'releases' ? 'uploads its code' : 'uses the script strategy'}`,
      'Use the releases strategy with a repository the Server fetches from.',
    );
  return { ...rest, repository };
}

const scriptOf = (target: UsableTarget): string =>
  buildCiScript({
    path: target.settings.path,
    environmentKey: target.environment.key,
    branch: target.branch,
    recipe: ciRecipe(target),
  });

const serverOf = (store: DeployCiDeps['store'], target: UsableTarget): Server => {
  const server = store.servers.get(target.server.id);
  if (!server) throw suiteError('NOT_FOUND', `Server ${target.server.id} not found`);
  return server;
};

const workflowOf = (target: UsableTarget, server: Server, read: CiRead): string =>
  workflowText({
    environmentKey: target.environment.key,
    branch: target.branch,
    host: server.host,
    port: server.port,
    user: server.user,
    hostKeys: read.hostKeys,
  });

/** The workflow file in the Project folder, as {brand} tells it apart. */
async function workflowState(
  file: string,
  environmentKey: string,
  rendered: string,
): Promise<DeployCiWorkflowState> {
  const found = await lstat(file).catch(() => null);
  if (found === null) return 'absent';
  if (!found.isFile()) return 'foreign';
  const text = await readFile(file, 'utf8').catch(() => '');
  if (text.split('\n')[0] !== workflowHeader(environmentKey)) return 'foreign';
  return text === rendered ? 'ours' : 'stale';
}

/** Each folder from the Project folder down to the workflow's, made when missing; never a link, never outside. */
async function workflowFolder(root: string, relative: string): Promise<string> {
  const rootReal = await realpath(root);
  let folder = rootReal;
  for (const part of path.dirname(relative).split('/')) {
    folder = path.join(folder, part);
    const found = await lstat(folder).catch(() => null);
    if (found === null) await mkdir(folder);
    else if (!found.isDirectory())
      throw suiteError(
        'TOOL_FAILED',
        `${path.relative(rootReal, folder)} in the Project folder isn’t a folder.`,
        {
          hint: 'Make it a plain folder, then write the workflow again.',
        },
      );
  }
  if (path.relative(rootReal, await realpath(folder)).startsWith('..'))
    throw suiteError('TOOL_FAILED', 'The workflow’s folder leads out of the Project folder.');
  return folder;
}

export function createDeployCi(deps: DeployCiDeps): DeployCi {
  const { store, protection, now = () => new Date() } = deps;
  const plans = new Map<string, HeldPlan>();
  const onServer = <T>(
    target: UsableTarget,
    origin: OriginPort,
    signal: AbortSignal,
    use: (s: SshSession) => Promise<T>,
  ) => withSession(() => deps.open(target.server.id, origin, signal), use);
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
  /** The environment on the Server asked for (else its migrate one), and whether it deploys to more than that one. */
  const resolve = async (params: OnServer) => {
    const all = await deps.target(params);
    return { target: onOneServer(all, params.serverId), several: all.servers.length > 1 };
  };
  const severalServers = (target: UsableTarget) =>
    refusal(
      'DEPLOY_TARGET_INVALID',
      'severalServers',
      `Push-to-deploy deploys to one Server, and ${target.environment.name} deploys to several`,
      'Deploy an environment with several Servers from the app for now.',
    );
  const notInstalled = (target: UsableTarget) =>
    refusal(
      'INVALID_INPUT',
      'ciNotInstalled',
      `Push-to-deploy isn’t set up for ${target.environment.name} on ${target.server.name}`,
      'Set it up first: its key and script go on the Server before the workflow.',
    );

  /** The applied plan's timeline entry: the action and a public fingerprint, never the key line or the script. */
  const record = (plan: DeployCiPlan, label: string, revoked: string | null): void => {
    const data: DeployCiTimelineData = {
      serverId: plan.serverId,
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
        targetRef: plan.serverId,
        rung: plan.rung.rung,
        rungSource: plan.rung.source,
        link: serverLink(plan.serverId),
        data: { ...data },
      });
    } catch (error) {
      // The Project may have gone meanwhile: recording never fails an apply that changed the Server.
      deps.logger.warn('Recording a push-to-deploy key change failed', {
        code: isSuiteError(error) ? error.code : undefined,
      });
    }
  };

  return {
    async status(params, origin, signal) {
      const { target } = await resolve(params);
      const server = serverOf(store, target);
      const read = await onServer(target, origin, signal, (session) =>
        readCi(session, target.environment.key, signal),
      );
      const rendered = workflowOf(target, server, read);
      const relative = workflowPath(target.environment.key);
      let expected: string | null = null;
      try {
        expected = scriptOf(target);
      } catch {
        // A recipe push-to-deploy can't run: whatever is installed is stale.
      }
      return {
        projectId: target.project.id,
        environmentKey: target.environment.key,
        serverId: target.server.id,
        // A line someone changed, or more than one, is stale: never none, so it is never left on the Server unseen.
        state:
          read.keyLines.length === 0
            ? 'none'
            : read.keyLine !== null && read.script !== null && read.script === expected
              ? 'installed'
              : 'stale',
        fingerprint: installedFingerprint(read),
        keyPlace: read.keyLines.length === 0 ? null : 'home',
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
        problems: server.jumpHosts.length > 0 ? ['ciNeedsDirectSsh'] : [],
      };
    },

    async plan(params, origin, signal) {
      const { target, several } = await resolve(params);
      const server = serverOf(store, target);
      if (server.jumpHosts.length > 0)
        throw refusal(
          'INVALID_INPUT',
          'ciNeedsDirectSsh',
          `${server.name} is behind a jump host, which the CI’s ssh can’t take`,
          'Push-to-deploy needs a Server the CI reaches directly.',
        );
      const revoke = params.action === 'revoke';
      // One Server for now (review of #411): the workflow reaches one host. Revoke still takes a key away.
      if (several && !revoke) throw severalServers(target);
      const script = revoke ? null : scriptOf(target);
      if (!revoke && !recipeApproved(store, recipeUse(target)))
        throw refusal(
          'DEPLOY_TARGET_INVALID',
          'recipeNotApproved',
          `This machine hasn’t allowed ${target.environment.name}’s recipe`,
          'Approve the recipe, then set up push-to-deploy.',
        );
      const read = await onServer(target, origin, signal, (session) =>
        readCi(session, target.environment.key, signal),
      );
      if (params.action !== 'install' && read.keyLines.length === 0) throw notInstalled(target);
      const workflow = revoke ? null : workflowOf(target, server, read);
      const pair = revoke ? null : ciKeyPair(ciComment(target.environment.key));
      const keyLine = pair === null ? null : ciKeyLine(read.home, target.environment.key, pair.publicKey);
      const created = now();
      const facts = {
        projectId: target.project.id,
        environmentKey: target.environment.key,
        serverId: target.server.id,
        action: params.action,
        script,
        keyLine,
        fingerprint: pair?.fingerprint ?? null,
        keyPlace: 'home' as const,
        workflow:
          workflow === null
            ? null
            : { path: workflowPath(target.environment.key), text: workflow, hash: sha256(workflow) },
        riskClass: 'deploy' as const,
        createdAt: created.toISOString(),
      };
      const plan: DeployCiPlan = {
        planId: `ci_${randomUUID()}`,
        ...facts,
        rung: await rungInfo(protection, target.project.id, target.environment.key),
        warnings: read.sudo ? ['deployUserSudo'] : [],
        hash: sha256(JSON.stringify({ applet: 'deploy', ...facts })),
        expiresAt: new Date(created.getTime() + PREVIEW_TTL_MS).toISOString(),
      };
      const held: HeldPlan = {
        plan,
        label: target.label,
        revoked: revoke ? installedFingerprint(read) : null,
        binding: { host: server.host, port: server.port, user: server.user },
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
      // The Server the plan read, still: the same address and login (so the key line goes where the plan said).
      const server = store.servers.get(plan.serverId);
      if (
        !server ||
        Object.entries(held.binding).some(([key, value]) => server[key as keyof Server] !== value)
      )
        throw stale('deploy', label, 'mismatch');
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
      // The key went at the expiry while the prompt was open: no line goes on the Server without its key in hand.
      if (plan.action !== 'revoke' && secret === null) throw stale('deploy', label, 'expired');
      const change =
        plan.keyLine === null || plan.script === null ? null : { keyLine: plan.keyLine, script: plan.script };
      await withSession(
        () => deps.open(plan.serverId, origin, signal),
        (session) => writeCi(session, plan.environmentKey, change, signal),
      );
      record(plan, label, held.revoked);
      const copied = secret === null ? false : await deps.copySecret(secret, signal).catch(() => false);
      return { fingerprint: plan.fingerprint, copied, jobId: null };
    },

    discard(planId) {
      forget(planId);
    },

    async writeWorkflow(params, origin, signal) {
      const { target, several } = await resolve(params);
      if (several) throw severalServers(target);
      const server = serverOf(store, target);
      const read = await onServer(target, origin, signal, (session) =>
        readCi(session, target.environment.key, signal),
      );
      if (read.keyLines.length === 0) throw notInstalled(target);
      const rendered = workflowOf(target, server, read);
      if (sha256(rendered) !== params.hash) throw stale('deploy', target.label, 'mismatch');
      const relative = workflowPath(target.environment.key);
      const folder = await workflowFolder(target.project.rootPath, relative);
      const file = path.join(folder, path.basename(relative));
      if ((await workflowState(file, target.environment.key, rendered)) === 'foreign')
        throw refusal(
          'INVALID_INPUT',
          'workflowForeign',
          `${relative} in the Project folder is a file ${brand.name} didn’t write, so it stays as it is`,
          'Move or remove it, then write the workflow again.',
        );
      // Atomically: a new file beside it, renamed over it.
      const temporary = path.join(folder, `.${path.basename(relative)}.${randomUUID()}.tmp`);
      await writeFile(temporary, rendered, { flag: 'wx', mode: 0o644 });
      try {
        await rename(temporary, file);
      } catch (error) {
        await rm(temporary, { force: true });
        throw error;
      }
      return { path: relative };
    },
  };
}
