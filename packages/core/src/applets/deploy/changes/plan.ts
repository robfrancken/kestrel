import { randomBytes, randomUUID } from 'node:crypto';

import { brand, withBrand } from '@suite/brand';
import {
  formatDeepLink,
  PREVIEW_TTL_MS,
  SERVER_CHANGE_WARNINGS,
  SERVER_FILE_MAX_BYTES,
  suiteError,
  type ApprovalContext,
  type MonitorChangeDetail,
  type PreviewRequiredData,
  type RiskClass,
  type Server,
  type ServerChangeRequest,
  type ServerChangeSet,
  type ServerChangeWarning,
  type ServerManagedState,
  type ServerOperation,
  type ServerProbe,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { Protection } from '#core/runtime/protection';
import { packageManagerOf } from '#core/servers/dnf';
import { probeServer, rootOf } from '#core/servers/probe';
import type { OriginPort } from '#core/services';
import type { AppStore } from '#core/store/types';
import { lineDiff } from '#core/util/line-diff';
import type { ServerJobs } from '../jobs/jobs';
import { checkSshdLogins } from '../jobs/guard';
import { requireRoot, type RootPrivilege } from '../jobs/privilege';
import { actionOf, storedChangeSet } from '../jobs/records';
import { removeSecretFiles, writeSecretFiles } from '../jobs/secrets';
import { recipeProcesses, type RecipeProcess } from '../recipe-approval';
import { refusal } from '../refusals';
import type {
  AreaGuard,
  AreaModule,
  AreaModules,
  KeptValue,
  LinkedEnvironment,
  PlannedFile,
  SecretFile,
} from './area';
import { AREAS } from './areas';
import { cancelReboot } from './areas/upkeep-read';
import { driftOf } from './drift';
import {
  appUserOf,
  linkedEnvironment,
  linkedEnvironments,
  machineServes,
  type EnvironmentDeps,
} from './environments';
import { changeSetHash, secretsDigest } from './hash';
import { parseManaged, stampHeader, type HeaderLabel } from './header';
import { readServer, type LiveFile } from './read';
import { rungFor, serverContext } from './rung';
import { buildJobScript, checkOperations, isSecretFile, SERVER_LOCK_DIR } from './script';
import { managedState, ownersToRead } from './state';
import { isManagedPath } from './templates';

// The change-set engine (deploy Phase 2 plan §3.1–§3.3, DEPLOY-22, DEPLOY-23): deploy.changes.* and
// deploy.servers.state. A change set is planned from what the Server has now: the probe (root or passwordless sudo,
// else `sudoRequired` before anything is read), the files the area asks for, and the app's user. The area renders, the
// engine stamps each file's header, diffs it against the live text and adds the drift, the warnings, the rung of the
// change set's class (for its Project environment, else the Server's own tag) and the hash, and registers it as the
// approval's preview. Apply walks that rung for exactly that hash, then starts the job (changes/script.ts) through
// the jobs service. Change sets live in core memory for PREVIEW_TTL_MS and apply once. Each area (site, TLS, PHP,
// services, workers, cron, the firewall, Keep live) is a module in areas/ (area.ts). A firewall change set's lockout
// guard (§3.5) runs again once it is approved, over a connection opened for it, before its job starts.
//
// A heartbeat's URL (deploy Phase 4 plan §3.5, review focus 5) is a secret the core holds: the area renders from it
// and hands back the file that holds it, never an operation. The hash binds a salted digest of the values the change
// set was planned with, the salt kept here; apply reads them again and refuses `mismatch` once one has changed (a
// deploy.heartbeats.setUrl after the plan), and once approved, the files are written over stdin before the job. What
// the area keeps once the job succeeded (keepOnSuccess: the digest of the URL it wrote) goes to `keep` then, never before.

export interface ServerChangesDeps extends EnvironmentDeps {
  store: EnvironmentDeps['store'] & Pick<AppStore, 'servers'>;
  protection: Pick<Protection, 'requireApproval' | 'registerPreview' | 'effective'>;
  jobs: Pick<ServerJobs, 'start'>;
  /** A connected session to the Server; the caller closes it. */
  open(serverId: string, origin: OriginPort, signal?: AbortSignal): Promise<SshSession>;
  /** Who applies the change sets, as the server lock names them (deployer()). */
  by: string;
  now?: () => Date;
  /** The area modules; the tests swap in their own. */
  areas?: AreaModules;
  /** A secret of the Server's the core holds (a heartbeat's URL), decrypted; null when there is none. */
  secret?(serverId: string, key: string): Promise<string | null>;
  /** Keeps, or forgets (null), a value an area keeps once its job succeeded (AreaPlan.keepOnSuccess). */
  keep?(serverId: string, key: string, value: string | null): Promise<void>;
  /**
   * Main's approval of the environment's recipe with exactly the worker, scheduler and cron lines a change set rendered
   * (Q9, review of #292): `changed` when the project file names others now. Without it, a change set that runs those
   * lines never applies.
   */
  recipeApproval?(
    projectId: string,
    environmentKey: string,
    rendered: readonly RecipeProcess[],
  ): Promise<'approved' | 'notApproved' | 'changed'>;
}

export interface ServerChanges {
  /** NOT_FOUND for a Server that isn't saved; INVALID_INPUT `sudoRequired` before anything is read. */
  plan(
    serverId: string,
    request: ServerChangeRequest,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<ServerChangeSet>;
  /**
   * As plan(), with what the area adds for {applet.monitor}'s plan (servers/changes.ts, monitor applet design §4.9):
   * the packages, what a reboot stops, the units; null for an area that adds nothing.
   */
  planDetailed(
    serverId: string,
    request: ServerChangeRequest,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<{ changeSet: ServerChangeSet; detail: MonitorChangeDetail | null }>;
  /** PREVIEW_REQUIRED `missing`, `mismatch` or `expired` unless `hash` is a change set's that is still valid. */
  apply(
    changeSetId: string,
    hash: string,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<{ jobId: string }>;
  discard(changeSetId: string): void;
  state(serverId: string, origin: OriginPort, signal?: AbortSignal): Promise<ServerManagedState>;
  /**
   * Cancels the reboot a `reboot` change set scheduled (monitor applet design §4.9), as root: INVALID_INPUT
   * `noRebootScheduled` when none is.
   */
  cancelReboot(serverId: string, origin: OriginPort, signal?: AbortSignal): Promise<void>;
  /**
   * A change set over a session the caller opened and probed, for a provisioning plan (deploy Phase 3 plan §2 choice
   * 5): exactly as plan() builds it, `provision` steps included, but neither registered as a preview nor kept, and
   * not masked: what reaches a window or a record goes through storedChangeSet first. INVALID_INPUT `unsupportedOs`
   * for a probe of a system server changes don't support (review of #318).
   */
  planWith(
    server: Server,
    request: ServerChangeRequest,
    on: PlanSession,
    options?: PlanOptions,
  ): Promise<PlannedChangeSet>;
  /**
   * Starts the job of a change set planned with planWith, once the caller walked the approval that covers it (one
   * provisioning approval for many): a guarded change set's recheck first, over a new session, as apply does.
   */
  start(planned: PlannedChangeSet, origin: OriginPort, signal?: AbortSignal): Promise<{ jobId: string }>;
}

/** The session a change set is planned over, with the Server's probe and the privilege it allows (requireRoot). */
export interface PlanSession {
  session: SshSession;
  probe: ServerProbe;
  privilege: RootPrivilege;
}

export interface PlanOptions {
  /** What the area's inspect would read, read by the caller instead (an empty ufw, before ufw is installed). */
  inspected?: unknown;
  signal?: AbortSignal;
}

/**
 * What a change set is bound to on its Server besides its id: a change to any of them refuses apply. The login method
 * too (review of #330): a provisioning run approved for a key login never goes on for a password one.
 */
export type ServerBinding = Pick<Server, 'host' | 'port' | 'user' | 'environment' | 'auth'>;

export const bindingOf = (server: Server): ServerBinding => ({
  host: server.host,
  port: server.port,
  user: server.user,
  environment: server.environment,
  auth: server.auth,
});

export interface PlannedChangeSet {
  changeSet: ServerChangeSet;
  /** The Server as planned (review of #284): apply refuses `mismatch` once its address, user or tag changed. */
  binding: ServerBinding;
  /** The SSH user's home, where the job's run folder goes. */
  home: string;
  privilege: RootPrivilege;
  /** A firewall change set's lockout guard. */
  guard: AreaGuard | null;
  /**
   * The Project environment whose approved recipe it needs (workers, cron), and the lines it rendered: apply checks the
   * approval of those, never of what the project file says by then (review of #292).
   */
  needsApproval: {
    projectId: string;
    environmentKey: string;
    name: string;
    processes: RecipeProcess[];
  } | null;
  /**
   * The secrets the change set was planned with (a heartbeat's URL): their keys, the salt and digest its hash binds,
   * the files the core writes before the job, those the job removes once it has ended well, and what the core keeps
   * once it succeeded. Core memory only.
   */
  secrets: {
    keys: string[];
    salt: string;
    digest: string;
    files: SecretFile[];
    drop: string[];
    keep: KeptValue[];
  } | null;
  /** What the area adds for {applet.monitor} (AreaPlan.detail). */
  detail: MonitorChangeDetail | null;
}

/** The most change sets the core keeps; the oldest go first. */
const MAX_CHANGE_SETS = 100;

/** PREVIEW_REQUIRED: the approval's preview is missing, expired, or not the one shown. */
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

/** deploy.openServer at the Server: where an approval's link goes. */
export const serverLink = (serverId: string): string =>
  formatDeepLink({ commandId: 'deploy.openServer', payload: { serverId } }, brand.executableName);

/**
 * Facts only: `site apply · web-1 · 2 files, 3 commands`. A heartbeat's names where it pings, which the units don't
 * (review of #416): `heartbeat install · web-1 · pings hc-ping.com:443 · 2 files, 2 commands`.
 */
function summaryOf(
  changeSet: Pick<ServerChangeSet, 'request' | 'serverName' | 'operations' | 'serverReaches'>,
): string {
  const { request, operations } = changeSet;
  const count = (kind: ServerOperation['kind']) => operations.filter((op) => op.kind === kind).length;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const action = actionOf(request);
  const counts = `${plural(count('file'), 'file')}, ${plural(count('command'), 'command')}`;
  const pings =
    request.area === 'heartbeat' && changeSet.serverReaches.length > 0
      ? ` · pings ${changeSet.serverReaches.join(', ')}`
      : '';
  return `${request.area} ${action} · ${changeSet.serverName}${pings} · ${counts}`;
}

/** A server's upkeep, which also runs on the RHEL family's dnf-based systems (server observability, item 6). */
const UPKEEP_AREAS: ReadonlySet<ServerChangeRequest['area']> = new Set(['updates', 'reboot', 'restart']);

/**
 * INVALID_INPUT `unsupportedOs` unless the probe found a system server changes support: Ubuntu 24.04 or 26.04, or
 * Debian 12; and for updates, a reboot or a restart, a dnf-based one too.
 */
function requireSupported(server: Server, probe: ServerProbe, area: ServerChangeRequest['area']): void {
  if (probe.supported || (UPKEEP_AREAS.has(area) && packageManagerOf(probe.os) === 'dnf')) return;
  throw refusal(
    'INVALID_INPUT',
    'unsupportedOs',
    `${server.name} runs ${probe.os?.pretty || 'an unknown system'}: server changes need Ubuntu 24.04 or 26.04, or Debian 12`,
  );
}

const DESCRIBED: Record<Exclude<LiveFile['kind'], 'file' | 'absent'>, string> = {
  link: 'a link',
  other: 'not a regular file',
  large: `larger than ${SERVER_FILE_MAX_BYTES / 1024} KiB`,
  unreadable: 'not readable',
  binary: 'not text',
};

/**
 * A planned file as the change set shows it: the live text before (so the diff shows exactly what is replaced), the
 * stamped text after, the diff and the drift; null when the file is already as planned. A link, or a file it can't
 * show, is refused.
 */
function fileOperation(
  planned: PlannedFile,
  live: LiveFile | undefined,
  label: HeaderLabel | null,
): ServerOperation | null {
  if (!isManagedPath(planned.path)) throw new Error(`${planned.path} is not a managed path`);
  const found = live ?? { kind: 'absent' };
  if (found.kind !== 'file' && found.kind !== 'absent')
    throw refusal(
      'INVALID_INPUT',
      'notManaged',
      withBrand(`${planned.path} on the Server is ${DESCRIBED[found.kind]}: {brand} doesn’t change it`),
    );
  const before = found.kind === 'file' ? found.text : null;
  const after =
    planned.body === null
      ? null
      : stampHeader(planned.path, planned.body, planned.label === undefined ? label : planned.label);
  if (before === after) return null;
  const diff = lineDiff(before, after, {
    from: before === null ? '/dev/null' : planned.path,
    to: after === null ? '/dev/null' : planned.path,
  });
  if (Buffer.byteLength(diff, 'utf8') > SERVER_FILE_MAX_BYTES)
    throw refusal('INVALID_INPUT', 'notManaged', `The changes to ${planned.path} are too large to show`);
  return {
    kind: 'file',
    path: planned.path,
    owner: planned.owner,
    group: planned.group,
    mode: planned.mode,
    before,
    beforeHash: found.kind === 'file' ? found.hash : null,
    after,
    diff,
    drift: driftOf(before, planned.body),
  };
}

/** The area's warnings and the engine's: a hand edit or a foreign file replaced; in the contract's order. */
function warningsOf(
  operations: readonly ServerOperation[],
  extra: readonly (ServerChangeWarning | null)[],
): ServerChangeWarning[] {
  const found = new Set(extra);
  for (const op of operations) {
    if (op.kind !== 'file') continue;
    const replaced =
      op.after === null || parseManaged(op.after)?.body !== parseManaged(op.before ?? '')?.body;
    if (op.drift === 'handEdited' && replaced) found.add('handEditedOverwritten');
    if (op.drift === 'foreign') found.add('foreignFile');
  }
  return SERVER_CHANGE_WARNINGS.filter((warning) => found.has(warning));
}

export function createServerChanges(deps: ServerChangesDeps): ServerChanges {
  const { store, protection } = deps;
  const now = deps.now ?? (() => new Date());
  const areas = deps.areas ?? AREAS;
  const changeSets = new Map<string, PlannedChangeSet>();

  function serverOf(serverId: string): Server {
    const server = store.servers.get(serverId);
    if (!server) throw suiteError('NOT_FOUND', `Server ${serverId} not found`);
    return server;
  }

  function moduleOf<R extends ServerChangeRequest>(request: R): AreaModule<R, unknown> {
    const found = areas[request.area] as AreaModule<R, unknown> | undefined;
    if (!found)
      throw suiteError('UNSUPPORTED', `Changes to ${request.area} are not implemented in this version`);
    return found;
  }

  const register = (changeSet: ServerChangeSet): void => {
    protection.registerPreview({
      applet: 'deploy',
      riskClass: changeSet.riskClass,
      target: changeSet.serverName,
      payloadHash: changeSet.hash,
      summary: summaryOf(changeSet),
    });
  };

  function keep(stored: PlannedChangeSet): void {
    const at = now().getTime();
    for (const [id, { changeSet }] of changeSets)
      if (Date.parse(changeSet.expiresAt) < at) changeSets.delete(id);
    while (changeSets.size >= MAX_CHANGE_SETS) changeSets.delete(changeSets.keys().next().value as string);
    changeSets.set(stored.changeSet.changeSetId, stored);
  }

  /** The secrets `keys` names that the core holds for the Server, decrypted, by key. */
  async function readSecrets(serverId: string, keys: readonly string[]): Promise<Map<string, string>> {
    const values = new Map<string, string>();
    for (const key of keys) {
      const value = (await deps.secret?.(serverId, key)) ?? null;
      if (value !== null) values.set(key, value);
    }
    return values;
  }

  /** PREVIEW_REQUIRED `mismatch` when a secret the change set was planned with has changed since, or gone. */
  async function requireSameSecrets(stored: PlannedChangeSet): Promise<void> {
    const { changeSet, secrets } = stored;
    if (secrets === null) return;
    const values = await readSecrets(changeSet.serverId, secrets.keys);
    if (secretsDigest(values, secrets.salt) !== secrets.digest)
      throw stale(changeSet.riskClass, changeSet.serverName, 'mismatch');
  }

  async function withSession<T>(
    serverId: string,
    origin: OriginPort,
    signal: AbortSignal | undefined,
    use: (session: SshSession) => Promise<T>,
  ): Promise<T> {
    const session = await deps.open(serverId, origin, signal);
    try {
      return await use(session);
    } finally {
      await session.close();
    }
  }

  /**
   * The change set for `request` on `server`, over a session and a probe the caller has: what the area reads, renders
   * and diffs, the warnings, the rung and the hash, and what applying it needs. Nothing is registered or kept: plan()
   * does that for the Server page, and a provisioning plan registers one preview for all of its change sets (deploy
   * Phase 3 plan §2 choice 5). The change set is exactly as planned, never masked for a window.
   */
  async function render(
    server: Server,
    request: ServerChangeRequest,
    module: AreaModule<ServerChangeRequest, unknown>,
    environment: LinkedEnvironment | null,
    { session, probe, privilege }: PlanSession,
    options: PlanOptions,
  ): Promise<PlannedChangeSet> {
    const { signal } = options;
    const wants = module.reads(request, environment);
    const deployPath = wants.appUser && environment ? environment.settings.path : null;
    const read = await readServer(
      session,
      {
        root: privilege,
        paths: wants.paths,
        managed: wants.managed === true,
        owners: deployPath === null ? [] : [deployPath],
        certificates: wants.certificates === true,
        resolve: wants.resolve ?? [],
        backupUnits: wants.backupUnits === true,
      },
      signal,
    );
    const app =
      deployPath !== null && environment
        ? appUserOf(
            read.owners.get(deployPath) ?? null,
            read.passwordless.has(deployPath),
            server,
            environment,
            privilege,
          )
        : null;
    // A caller that read the area's state itself (a provisioning plan, for a ufw not installed yet) passes it.
    const serves = wants.serves === true ? machineServes(deps, server) : undefined;
    const inspected =
      options.inspected !== undefined
        ? options.inspected
        : await module.inspect?.({
            request,
            environment,
            session,
            server,
            probe,
            privilege,
            ...(signal === undefined ? {} : { signal }),
          });
    const secretValues = await readSecrets(server.id, wants.secrets ?? []);
    const planned = module.plan({
      request,
      server,
      probe,
      privilege,
      environment,
      appUser: app?.user ?? null,
      appHome: deployPath === null ? null : (read.homes.get(deployPath) ?? null),
      appGroup: deployPath === null ? null : (read.groups.get(deployPath) ?? null),
      live: read.files,
      inspected,
      ...(wants.certificates === true ? { certificates: read.certificates } : {}),
      dns: read.dns,
      ...(wants.secrets === undefined ? {} : { secrets: secretValues }),
      ...(serves === undefined ? {} : { serves }),
    });
    const secretFiles = planned.secretFiles ?? [];
    const drop = planned.dropSecrets ?? [];
    const kept = planned.keepOnSuccess ?? [];
    if ((secretFiles.length > 0 || drop.length > 0 || kept.length > 0) && (wants.secrets ?? []).length === 0)
      throw new Error('An area writes a secret file, or keeps a value, only from the secrets it read');
    for (const path of [...secretFiles.map((file) => file.path), ...drop])
      if (!isSecretFile(path)) throw new Error(`${path} is not a secret file`);
    const secretSalt = randomBytes(32).toString('hex');
    const secrets =
      (wants.secrets ?? []).length === 0
        ? null
        : {
            keys: [...(wants.secrets ?? [])],
            salt: secretSalt,
            digest: secretsDigest(secretValues, secretSalt),
            files: secretFiles,
            drop,
            keep: kept,
          };
    const label = environment && {
      project: environment.project.name,
      environmentKey: environment.environment.key,
    };
    const operations = planned.operations.flatMap((op): ServerOperation[] => {
      if (op.kind === 'file') {
        const file = fileOperation(op, read.files.get(op.path), label);
        return file === null ? [] : [file];
      }
      if (op.kind === 'command') return [{ ...op, argv: [...op.argv], sudo: privilege === 'sudo' }];
      return [structuredClone(op)];
    });
    checkOperations(operations);
    const environmentContext: ApprovalContext | null = environment && {
      projectId: environment.project.id,
      environmentKey: environment.environment.key,
    };
    const { context, rung } = environmentContext
      ? {
          context: environmentContext,
          rung: await rungFor(protection, environmentContext, planned.riskClass),
        }
      : await serverContext(deps, server, planned.riskClass, serves?.environments);
    const at = now();
    const facts = {
      serverId: server.id,
      request: structuredClone(request),
      operations,
      riskClass: planned.riskClass,
      createdAt: at.toISOString(),
    };
    const changeSet: ServerChangeSet = {
      changeSetId: `cs_${randomUUID()}`,
      serverName: server.name,
      ...facts,
      rung,
      context,
      // The secrets' digest, never their values: the change set shows none of them.
      hash: changeSetHash(
        { ...facts, ...(secrets === null ? {} : { secrets: secrets.digest }) },
        randomBytes(32).toString('hex'),
      ),
      serverReaches: [...new Set(planned.serverReaches ?? [])],
      warnings: warningsOf(operations, [...(planned.warnings ?? []), app?.warning ?? null]),
      expiresAt: new Date(at.getTime() + PREVIEW_TTL_MS).toISOString(),
    };
    return {
      changeSet,
      binding: bindingOf(server),
      home: probe.home,
      privilege,
      guard: planned.guard ?? null,
      needsApproval:
        planned.needsApprovedRecipe === true && environment
          ? {
              projectId: environment.project.id,
              environmentKey: environment.environment.key,
              name: environment.environment.name,
              // The settings the area rendered from: these are the lines the change set installs.
              processes: recipeProcesses(environment.settings),
            }
          : null,
      secrets,
      detail: planned.detail ?? null,
    };
  }

  /** The approved change set's job: a guarded one's recheck first, then the job (apply, and a provisioning run). */
  async function start(
    stored: PlannedChangeSet,
    origin: OriginPort,
    signal: AbortSignal | undefined,
  ): Promise<{ jobId: string }> {
    const { changeSet, guard, secrets } = stored;
    // The rules must still let this machine through from where it is now, over a connection made after the approval.
    if (guard !== null)
      await withSession(changeSet.serverId, origin, signal, async (session) => {
        if (guard.job.kind === 'sshd')
          await checkSshdLogins(session, guard.job.logins, changeSet.request, signal);
        await guard.recheck(session, signal);
      });
    // The URLs the approval covered, still (a setUrl while the prompt was open), written before the job checks them.
    await requireSameSecrets(stored);
    const written =
      secrets === null || secrets.files.length === 0
        ? []
        : await withSession(changeSet.serverId, origin, signal, (session) =>
            writeSecretFiles(session, stored.privilege, secrets.files, signal),
          );
    const kept = secrets?.keep ?? [];
    // A value that can't be kept leaves a later plan unsure where the Server pings, which it then says nothing of.
    const keep = () => {
      for (const { key, value } of kept)
        void deps.keep?.(changeSet.serverId, key, value).catch(() => undefined);
    };
    try {
      return await deps.jobs.start(
        {
          changeSet,
          home: stored.home,
          ...(kept.length === 0 ? {} : { succeeded: keep }),
          build: (job) =>
            buildJobScript({
              ...job,
              lockDir: SERVER_LOCK_DIR,
              by: deps.by,
              privilege: stored.privilege,
              operations: changeSet.operations,
              ...(guard === null ? {} : { guard: guard.job }),
              secrets: written,
              dropSecrets: secrets?.drop ?? [],
            }),
        },
        origin,
        signal,
      );
    } catch (error) {
      // No job removes the files it made: these go now, as best they can (security review of #416). A job that did
      // start after all finds them gone in `verify`, and changes nothing.
      const made = written.filter((file) => file.isNew).map((file) => file.path);
      if (made.length > 0)
        await withSession(changeSet.serverId, origin, undefined, (session) =>
          removeSecretFiles(session, stored.privilege, made),
        ).catch(() => undefined);
      throw error;
    }
  }

  async function planDetailed(
    serverId: string,
    request: ServerChangeRequest,
    origin: OriginPort,
    signal: AbortSignal | undefined,
  ): Promise<{ changeSet: ServerChangeSet; detail: MonitorChangeDetail | null }> {
    // A provisioning step is one change set of a provisioning plan, which one `provision` approval covers with the
    // rest (deploy Phase 3 plan §3.3): deploy.changes.plan never plans one alone (review of #315).
    if (request.area === 'provision')
      throw refusal(
        'INVALID_INPUT',
        'provisionOnly',
        'Provisioning steps are planned with the rest of a provisioning run',
        'Plan them from the Server’s Provision tab.',
      );
    const server = serverOf(serverId);
    const module = moduleOf(request);
    const environment =
      'projectId' in request
        ? await linkedEnvironment(deps, server, request.projectId, request.environmentKey)
        : null;
    return withSession(serverId, origin, signal, async (session) => {
      const probe = await probeServer(session, signal);
      const privilege = requireRoot(probe.privilege, server.user);
      requireSupported(server, probe, request.area);
      const planned = await render(
        server,
        request,
        module,
        environment,
        { session, probe, privilege },
        {
          ...(signal === undefined ? {} : { signal }),
        },
      );
      register(planned.changeSet);
      keep(planned);
      // The core applies the files exactly as hashed; what the window shows has secret-named settings (a hand-edited
      // pool's env[DB_PASSWORD]) and the Let's Encrypt email masked, as a job record does.
      return { changeSet: storedChangeSet(planned.changeSet), detail: planned.detail };
    });
  }

  return {
    async plan(serverId, request, origin, signal) {
      return (await planDetailed(serverId, request, origin, signal)).changeSet;
    },

    planDetailed,

    async apply(changeSetId, hash, origin, signal) {
      const stored = changeSets.get(changeSetId);
      if (!stored) throw stale('write', changeSetId, 'missing');
      const { changeSet } = stored;
      if (hash !== changeSet.hash) throw stale(changeSet.riskClass, changeSet.serverName, 'mismatch');
      if (now().getTime() > Date.parse(changeSet.expiresAt)) {
        changeSets.delete(changeSetId);
        throw stale(changeSet.riskClass, changeSet.serverName, 'expired');
      }
      // The Server the change set was read from, still: the same address, user and tag (so the rung shown still holds).
      const server = store.servers.get(changeSet.serverId);
      const binding = server && bindingOf(server);
      if (
        !binding ||
        Object.entries(stored.binding).some(([key, value]) => binding[key as keyof ServerBinding] !== value)
      )
        throw stale(changeSet.riskClass, changeSet.serverName, 'mismatch');
      // A heartbeat's URL the user saw it with, still (review of #394, item 6): a setUrl since is a mismatch.
      await requireSameSecrets(stored);
      // Worker and cron lines run only once main's box approved them with the recipe (Q9), checked when they would run:
      // the lines this change set rendered, which must still be the project file's (review of #292).
      const { needsApproval } = stored;
      if (needsApproval !== null) {
        const approval =
          (await deps.recipeApproval?.(
            needsApproval.projectId,
            needsApproval.environmentKey,
            needsApproval.processes,
          )) ?? 'notApproved';
        if (approval === 'changed') throw stale(changeSet.riskClass, changeSet.serverName, 'mismatch');
        if (approval !== 'approved')
          throw refusal(
            'DEPLOY_TARGET_INVALID',
            'recipeNotApproved',
            `This machine hasn’t allowed the worker and cron lines for ${needsApproval.name}`,
            'Approve the recipe, then apply the changes.',
          );
      }
      try {
        await protection.requireApproval(
          {
            applet: 'deploy',
            riskClass: changeSet.riskClass,
            target: changeSet.serverName,
            context: changeSet.context,
            previewHash: changeSet.hash,
            summary: summaryOf(changeSet),
            link: serverLink(changeSet.serverId),
            atLeast: changeSet.rung.rung,
          },
          origin,
          signal,
        );
      } catch (error) {
        // A declined prompt used the preview up: register it again while the change set is valid.
        if (changeSets.get(changeSetId) === stored && now().getTime() <= Date.parse(changeSet.expiresAt))
          register(changeSet);
        throw error;
      }
      // Each change set applies once: another apply, or a discard, may have taken it while the prompt was open.
      if (changeSets.get(changeSetId) !== stored)
        throw stale(changeSet.riskClass, changeSet.serverName, 'missing');
      changeSets.delete(changeSetId);
      return start(stored, origin, signal);
    },

    discard(changeSetId) {
      changeSets.delete(changeSetId);
    },

    start,

    async planWith(server, request, on, options = {}) {
      requireSupported(server, on.probe, request.area);
      const module = moduleOf(request);
      const environment =
        'projectId' in request
          ? await linkedEnvironment(deps, server, request.projectId, request.environmentKey)
          : null;
      return render(server, request, module, environment, on, options);
    },

    async cancelReboot(serverId, origin, signal) {
      const server = serverOf(serverId);
      await withSession(serverId, origin, signal, async (session) => {
        const probe = await probeServer(session, signal);
        await cancelReboot(session, requireRoot(probe.privilege, server.user), server, signal);
      });
    },

    async state(serverId, origin, signal) {
      const server = serverOf(serverId);
      const environments = await linkedEnvironments(deps, server);
      return withSession(serverId, origin, signal, async (session) => {
        const probe = await probeServer(session, signal);
        const root = rootOf(probe.privilege);
        const owners = ownersToRead(environments, areas);
        const read = await readServer(
          session,
          { root, paths: [], managed: true, owners, certificates: root !== null },
          signal,
        );
        const state = managedState({ read, environments, areas, server, probe });
        for (const module of Object.values(areas))
          if (module.state)
            Object.assign(
              state,
              await module.state({ session, root, probe, ...(signal === undefined ? {} : { signal }) }),
            );
        return state;
      });
    },
  };
}
