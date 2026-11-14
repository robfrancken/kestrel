import { createHash, randomBytes, randomUUID } from 'node:crypto';

import {
  DEPLOY_SERVER_REACHES_MAX,
  isSameMachine,
  PREVIEW_TTL_MS,
  PROVISION_FOUND_MAX_LENGTH,
  PROVISION_MODULES,
  PROVISION_RESERVED_USERS,
  ProvisionProfileSchema,
  stricterRung,
  suiteError,
  type ApprovalContext,
  type DeployRungInfo,
  type DeployUnsafeValueData,
  type ProvisionContext,
  type ProvisionModuleId,
  type ProvisionModulePlan,
  type ProvisionPlan,
  type ProvisionProfile,
  type ProvisionWarning,
  type RiskClass,
  type Server,
  type ServerChangeRequest,
  type ServerOperation,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { Protection } from '#core/runtime/protection';
import type { AppStore, ProvisionRunPlan } from '#core/store/types';
import { probeServer } from '#core/servers/probe';
import type { OriginPort } from '#core/services';
import { PROVISION_MODULE_CHECKS } from '../changes/areas/provision';
import {
  plural,
  type ModuleCheck,
  type ProvisionModules,
  type ProvisionRead,
} from '../changes/areas/provision/module';
import { machineLinks } from '../changes/environments';
import { canonicalJson } from '../changes/hash';
import {
  bindingOf,
  type PlannedChangeSet,
  type PlanSession,
  type ServerBinding,
  type ServerChanges,
} from '../changes/plan';
import { emptyFirewallRead } from '../changes/areas/firewall';
import { refuseSystemAccount } from '../changes/areas/provision/user';
import { parseSshConnection } from '#core/servers/addresses';
import { readFirewall } from '#core/servers/firewall-read';
import { readServer, type LiveFile } from '../changes/read';
import { UNIX_NAME } from '../changes/templates';
import { rungFor, serverContext } from '../changes/rung';
import { storedChangeSet } from '../jobs/records';
import { refusal } from '../refusals';
import { newMarker, withSession } from '#core/servers/remote';
import {
  deployUserSudo,
  preconditionsOf,
  PRECONDITION_REASONS,
  rootOf,
  warningsIn,
  type ProvisionCheckDeps,
} from './check';
import { readFacts } from './facts';

// deploy.provision.plan (deploy Phase 3 plan §3.3, §3.5): what one `provision` approval covers. The refusals that need
// nothing from the Server come first (a password login, no key, root login off for a root login); then, over one
// session and one probe, the preconditions, the deploy user, and each module's check in run order: `off`, `done`, or
// `apply` with its change sets, each planned by the engine's planWith. The rung is `provision`'s for the context (a
// Project environment linked to this machine, or the strictest tag of its records), raised to the highest change
// set's; one salted hash covers the profile, the context and every change set; one preview is registered. The plan
// lives PREVIEW_TTL_MS in core memory. The run plans each change set again just before its job (recheck): it starts
// only the operations approved.

export interface ProvisionPlannerDeps extends ProvisionCheckDeps {
  /** And the Servers' secrets: whether another record of the machine has a stored password (review of #338). */
  store: ProvisionCheckDeps['store'] & Pick<AppStore, 'serverSecrets'>;
  protection: Pick<Protection, 'registerPreview' | 'effective'>;
  changes: Pick<ServerChanges, 'planWith'>;
  now?: () => Date;
  /** The modules' checks; the tests swap in their own for the modules later work packages build. */
  modules?: ProvisionModules;
}

/** What a run provisions: the Server as planned (a run stored before PR 5 has no `auth`), and the profile. */
export interface ProvisionTarget {
  serverId: string;
  profile: ProvisionProfile;
  binding: ProvisionRunPlan['binding'];
}

/** One approved change set: its module, its request, and SHA-256 of its operations as the user saw them. */
export interface ProvisionItem {
  module: ProvisionModuleId;
  request: ServerChangeRequest;
  operationsHash: string;
}

export interface StoredProvisionPlan {
  /** As the window got it: each change set as a record keeps it (storedChangeSet). */
  plan: ProvisionPlan;
  run: ProvisionTarget;
  items: ProvisionItem[];
}

export interface ProvisionPlanner {
  plan(
    serverId: string,
    profile: ProvisionProfile,
    context: ProvisionContext | undefined,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<ProvisionPlan>;
  /** The plan while it is kept (until it is applied or discarded, or a while after it expires). */
  stored(planId: string): StoredProvisionPlan | null;
  /** Removes the plan and answers it: each plan applies once. */
  take(planId: string): StoredProvisionPlan | null;
  discard(planId: string): void;
  /** Registers the plan's preview again, after a declined approval. */
  register(plan: ProvisionPlan): void;
  /**
   * One approved change set planned again over a new session, just before its job: `done` when its module's check now
   * finds everything in place; INVALID_INPUT `changedSincePlan` when the Server's record changed, or when the change
   * set's operations aren't the ones approved; else the change set to start.
   */
  recheck(
    run: ProvisionTarget,
    item: ProvisionItem,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<{ done: true } | { done: false; planned: PlannedChangeSet }>;
}

/** The most plans the core keeps; the oldest go first. */
const MAX_PLANS = 20;

/**
 * Modules in the contract that this version doesn't build yet, so a plan leaves them out (monitor applet design §4.8:
 * WP 16.14 builds `monitorAccess` and removes it here). Any other module missing from the map still refuses the plan
 * UNSUPPORTED: a plan never skips one quietly.
 */
const NOT_BUILT_YET: ReadonlySet<ProvisionModuleId> = new Set(['monitorAccess']);

/** SHA-256 of a change set's operations, in canonical JSON: what the run compares before each job. */
export const operationsHash = (operations: readonly ServerOperation[]): string =>
  createHash('sha256').update(canonicalJson(operations), 'utf8').digest('hex');

/**
 * The plan's hash (§3.3 step 5): SHA-256, the plan's random salt first as a change set's is (review of #293), then
 * canonical JSON of the applet, the kind, the Server, the profile, the context, every module's state and change sets'
 * requests, classes and operations, and the plan's `createdAt`.
 */
export function provisionHash(
  facts: {
    serverId: string;
    profile: ProvisionProfile;
    context: ApprovalContext;
    modules: {
      id: ProvisionModuleId;
      state: ProvisionModulePlan['state'];
      changeSets: {
        request: ServerChangeRequest;
        riskClass: RiskClass;
        operations: readonly ServerOperation[];
      }[];
    }[];
    createdAt: string;
  },
  salt: string,
): string {
  return createHash('sha256')
    .update(salt, 'utf8')
    .update('\0')
    .update(canonicalJson({ applet: 'deploy', kind: 'provision', ...facts }), 'utf8')
    .digest('hex');
}

/** Facts only: `provision web-1 · 9 modules · 13 change sets`. */
export function summaryOf(plan: Pick<ProvisionPlan, 'serverName' | 'modules'>): string {
  const applied = plan.modules.filter((m) => m.state === 'apply');
  const sets = applied.reduce((total, m) => total + m.changeSets.length, 0);
  return `provision ${plan.serverName} · ${plural(applied.length, 'module')} · ${plural(sets, 'change set')}`;
}

/**
 * What needs nothing from the Server: a login hardening would lock out, this one or another saved record's of the same
 * machine (no guard proves those), and a deploy user no key logs in as or that is the provisioning login itself.
 */
function refuseProfile(
  server: Server,
  profile: ProvisionProfile,
  others: readonly { server: Server; storedPassword: boolean }[],
): void {
  // The login is a guard's login and goes into sshd -T: a plain user name only (review of #330).
  if (!UNIX_NAME.test(server.user))
    throw suiteError('INVALID_INPUT', `${server.name} logs in as a user whose name provisioning can’t use`, {
      hint: 'Provision through a login named with lowercase letters, digits, _ and -, such as root or ubuntu.',
      data: { reason: 'unsafeValue', field: 'user' } satisfies DeployUnsafeValueData,
    });
  if (server.auth === 'password' || server.auth === 'keyboardInteractive')
    throw refusal(
      'INVALID_INPUT',
      'keyLoginRequired',
      `${server.name} logs in with a password, which provisioning turns off`,
      'Log in with a key first: add your key, then change the Server’s login to use it.',
    );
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
  if ((PROVISION_RESERVED_USERS as readonly string[]).includes(profile.deployUser))
    throw refusal(
      'INVALID_INPUT',
      'deployUserReserved',
      `${profile.deployUser} belongs to the system or a service`,
    );
  // The deploy user has no sudo; the login that provisions keeps its own (review of #330).
  if (profile.deployUser === server.user)
    throw refusal(
      'INVALID_INPUT',
      'deployUserReserved',
      `The deploy user can’t be ${server.user}, the login that provisions ${server.name}`,
      'Choose another name for the deploy user, such as deploy.',
    );
  for (const { server: other, storedPassword } of others) {
    // `auto` falls back to a stored password when its key fails (review of #338).
    if (
      other.auth === 'password' ||
      other.auth === 'keyboardInteractive' ||
      (other.auth === 'auto' && storedPassword)
    )
      throw refusal(
        'INVALID_INPUT',
        'keyLoginRequired',
        `${other.name}, another saved Server of the same machine, logs in with a password, or can fall back to its stored one, which provisioning turns off`,
        `Change ${other.name}’s login to a key, or remove it, then plan again.`,
      );
    if (profile.rootLogin === 'no' && other.user === 'root')
      throw refusal(
        'INVALID_INPUT',
        'rootLoginInUse',
        `${other.name}, another saved Server of the same machine, logs in as root: turning root login off would lock it out`,
        'Keep root login by key, or remove that Server first.',
      );
  }
}

/** refuseProfile for `server`, with every other saved record of the same machine (review of #330). */
export function refuseLogins(
  store: Pick<AppStore, 'servers' | 'serverSecrets'>,
  server: Server,
  profile: ProvisionProfile,
): void {
  const others = store.servers
    .list()
    .filter((other) => other.id !== server.id && isSameMachine(server, other))
    .map((other) => ({
      server: other,
      storedPassword: store.serverSecrets.get(other.id, 'password') !== null,
    }));
  refuseProfile(server, profile, others);
}

export function createProvisionPlanner(deps: ProvisionPlannerDeps): ProvisionPlanner {
  const { store, protection } = deps;
  const now = deps.now ?? (() => new Date());
  const modules = deps.modules ?? PROVISION_MODULE_CHECKS;
  const plans = new Map<string, StoredProvisionPlan>();

  function serverOf(serverId: string): Server {
    const server = store.servers.get(serverId);
    if (!server) throw suiteError('NOT_FOUND', `Server ${serverId} not found`);
    return server;
  }

  function moduleOf(id: ProvisionModuleId) {
    const found = modules[id];
    if (!found)
      throw suiteError('UNSUPPORTED', `Provisioning’s ${id} module is not implemented in this version`);
    return found;
  }

  /** The context a Project environment of this machine gives, or the strictest tag of its records. */
  async function contextOf(
    server: Server,
    context: ProvisionContext | undefined,
  ): Promise<{ context: ApprovalContext; rung: DeployRungInfo }> {
    if (context === undefined) return serverContext(deps, server, 'provision');
    const linked = machineLinks(deps, server).some(
      (link) => link.projectId === context.projectId && link.environmentKey === context.environmentKey,
    );
    if (!linked) throw refusal('NOT_FOUND', 'notLinked', `${server.name} isn’t linked to that environment`);
    const approval = { projectId: context.projectId, environmentKey: context.environmentKey };
    return { context: approval, rung: await rungFor(protection, approval, 'provision') };
  }

  /**
   * Over `session`: the probe, the preconditions (each failure refused with its reason), the deploy user, and what the
   * modules' checks read, with the files they compare.
   */
  async function readFor(
    server: Server,
    profile: ProvisionProfile,
    session: SshSession,
    signal?: AbortSignal,
  ) {
    const probe = await probeServer(session, signal);
    const root = rootOf(probe);
    const ids = PROVISION_MODULES.filter((id) => modules[id] !== undefined);
    const read: ProvisionRead = await readFacts(
      session,
      {
        root,
        users: [...new Set([server.user, profile.deployUser])],
        sshdLogins: root === null ? [] : [...new Set([server.user, profile.deployUser])],
        timezone: profile.timezone,
        packages: [...new Set(ids.flatMap((id) => modules[id]?.packages ?? []))],
        units: [...new Set(ids.flatMap((id) => modules[id]?.units ?? []))],
      },
      newMarker(),
      signal,
    );
    const failed = preconditionsOf(server, probe, read).find((p) => p.status === 'fail');
    if (failed)
      throw refusal(
        'INVALID_INPUT',
        PRECONDITION_REASONS[failed.id],
        failed.detail,
        failed.hint ?? undefined,
      );
    refuseSystemAccount(read, profile.deployUser, server);
    const paths = [...new Set(ids.flatMap((id) => modules[id]?.paths?.(profile) ?? []))];
    const live: ReadonlyMap<string, LiveFile> =
      paths.length === 0
        ? new Map()
        : (await readServer(session, { root, paths, managed: false, owners: [] }, signal)).files;
    // ufw as the firewall area reads it, for its module: null before `base` installs it.
    const firewall =
      modules.firewall === undefined
        ? undefined
        : probe.tools.ufw === null
          ? null
          : await readFirewall(session, root!, signal);
    return { on: { session, probe, privilege: root! } satisfies PlanSession, read, live, firewall };
  }

  /**
   * A change set over the plan's session, against the probe its module planned it for (check.probe: PHP's CLI default
   * after the versions it installs). The `provision` area's steps plan from what the plan read; the firewall from ufw
   * as the plan read it, or an empty ufw before `base` installs it (the run plans it again over ufw's real files).
   */
  function planOne(
    server: Server,
    request: ServerChangeRequest,
    check: ModuleCheck,
    found: Awaited<ReturnType<typeof readFor>>,
    signal: AbortSignal | undefined,
  ): Promise<PlannedChangeSet> {
    const on = check.probe === undefined ? found.on : { ...found.on, probe: check.probe };
    const client = parseSshConnection(found.read.connection ?? '');
    const inspected =
      request.area === 'provision'
        ? found.read
        : request.area !== 'firewall'
          ? undefined
          : (found.firewall ?? (client === null ? undefined : emptyFirewallRead(client)));
    return deps.changes.planWith(server, request, on, {
      ...(inspected === undefined ? {} : { inspected }),
      ...(signal === undefined ? {} : { signal }),
    });
  }

  function checkOf(
    id: ProvisionModuleId,
    server: Server,
    profile: ProvisionProfile,
    found: Awaited<ReturnType<typeof readFor>>,
  ): ModuleCheck | null {
    return moduleOf(id).check({
      server,
      probe: found.on.probe,
      profile,
      facts: found.read,
      live: found.live,
      ...(found.firewall === undefined ? {} : { firewall: found.firewall }),
    });
  }

  function keep(stored: StoredProvisionPlan): void {
    const at = now().getTime();
    for (const [id, { plan }] of plans) if (Date.parse(plan.expiresAt) < at) plans.delete(id);
    while (plans.size >= MAX_PLANS) plans.delete(plans.keys().next().value as string);
    plans.set(stored.plan.planId, stored);
  }

  const register = (plan: ProvisionPlan): void => {
    protection.registerPreview({
      applet: 'deploy',
      riskClass: 'provision',
      target: plan.serverName,
      payloadHash: plan.hash,
      summary: summaryOf(plan),
    });
  };

  return {
    async plan(serverId, wanted, context, origin, signal) {
      const server = serverOf(serverId);
      const parsed = ProvisionProfileSchema.safeParse(wanted);
      if (!parsed.success) throw suiteError('INVALID_INPUT', 'That isn’t a provisioning profile');
      const profile = parsed.data;
      // A module the profile turns on is never left out quietly (2.60.0: until WP 16.14 builds it).
      if (profile.monitorAccess === true && NOT_BUILT_YET.has('monitorAccess'))
        throw suiteError(
          'UNSUPPORTED',
          'Provisioning’s monitorAccess module is not implemented in this version',
        );
      refuseLogins(store, server, profile);
      const target = await contextOf(server, context);
      return withSession(
        () => deps.open(serverId, origin, signal),
        async (session) => {
          const found = await readFor(server, profile, session, signal);
          const planned: { id: ProvisionModuleId; check: ModuleCheck | null; sets: PlannedChangeSet[] }[] =
            [];
          for (const id of PROVISION_MODULES.filter((known) => !NOT_BUILT_YET.has(known))) {
            const check = checkOf(id, server, profile, found);
            const sets: PlannedChangeSet[] = [];
            if (check !== null && !check.done)
              for (const request of check.requests) {
                const set = await planOne(server, request, check, found, signal);
                if (set.changeSet.operations.length > 0) sets.push(set);
              }
            planned.push({ id, check, sets });
          }
          const state = ({ check, sets }: (typeof planned)[number]): ProvisionModulePlan['state'] =>
            check === null ? 'off' : sets.length === 0 ? 'done' : 'apply';
          const createdAt = now().toISOString();
          const facts = {
            serverId,
            profile,
            context: target.context,
            modules: planned.map((m) => ({
              id: m.id,
              state: state(m),
              changeSets: m.sets.map(({ changeSet }) => ({
                request: changeSet.request,
                riskClass: changeSet.riskClass,
                operations: changeSet.operations,
              })),
            })),
            createdAt,
          };
          const sets = planned.flatMap((m) => m.sets.map(({ changeSet }) => changeSet));
          // A gate only ever raises: the highest of provision's rung and every change set's, with where it came from.
          const rung = sets.reduce(
            (highest, set) =>
              stricterRung(highest.rung, set.rung.rung) === highest.rung ? highest : set.rung,
            target.rung,
          );
          const warnings = new Set<ProvisionWarning>(['passwordLoginOff']);
          if (deployUserSudo(found.read, profile.deployUser)) warnings.add('deployUserSudo');
          if (found.read.sshdMatch) warnings.add('sshdMatchBlocks');
          if (profile.rootLogin === 'keys') warnings.add('rootKeyLoginStays');
          const plan: ProvisionPlan = {
            planId: `pp_${randomUUID()}`,
            serverId,
            serverName: server.name,
            profile,
            modules: planned.map((m) => ({
              id: m.id,
              state: state(m),
              found: (m.check?.found ?? '').slice(0, PROVISION_FOUND_MAX_LENGTH),
              changeSets: m.sets.map(({ changeSet }) => storedChangeSet(changeSet)),
            })),
            riskClass: 'provision',
            rung,
            context: target.context,
            hash: provisionHash(facts, randomBytes(32).toString('hex')),
            serverReaches: [...new Set(sets.flatMap((set) => set.serverReaches))].slice(
              0,
              DEPLOY_SERVER_REACHES_MAX,
            ),
            warnings: warningsIn(warnings),
            createdAt,
            expiresAt: new Date(Date.parse(createdAt) + PREVIEW_TTL_MS).toISOString(),
          };
          register(plan);
          keep({
            plan,
            run: { serverId, profile, binding: bindingOf(server) },
            items: planned.flatMap((m) =>
              m.sets.map(({ changeSet }) => ({
                module: m.id,
                request: changeSet.request,
                operationsHash: operationsHash(changeSet.operations),
              })),
            ),
          });
          return structuredClone(plan);
        },
      );
    },

    stored(planId) {
      return plans.get(planId) ?? null;
    },

    take(planId) {
      const found = plans.get(planId) ?? null;
      plans.delete(planId);
      return found;
    },

    discard(planId) {
      plans.delete(planId);
    },

    register,

    async recheck(run, item, origin, signal) {
      const server = serverOf(run.serverId);
      const binding = bindingOf(server);
      const changed = (what: string) =>
        refusal(
          'INVALID_INPUT',
          'changedSincePlan',
          `${what} since the plan: nothing more was changed`,
          'Plan the provisioning again to see the Server as it is now.',
        );
      if (Object.entries(run.binding).some(([key, value]) => binding[key as keyof ServerBinding] !== value))
        throw changed(`${server.name}’s address, login or tag changed`);
      // Before each module: no login of the machine would be locked out now (review of #330).
      refuseLogins(store, server, run.profile);
      return withSession(
        () => deps.open(run.serverId, origin, signal),
        async (session) => {
          const found = await readFor(server, run.profile, session, signal);
          const check = checkOf(item.module, server, run.profile, found);
          if (check === null || check.done) return { done: true };
          const planned = await planOne(server, item.request, check, found, signal);
          if (operationsHash(planned.changeSet.operations) !== item.operationsHash)
            throw changed(`The changes for ‘${item.module}’ on ${server.name} differ from the ones approved`);
          return { done: false, planned };
        },
      );
    },
  };
}
