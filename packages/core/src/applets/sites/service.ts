import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { homedir, hostname, networkInterfaces, userInfo } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import {
  APP_LOG,
  isSuiteError,
  suiteError,
  type CORE_METHODS,
  type ParsedParamsOf,
  type PhpRuntime,
  type Site,
  type SiteCheck,
  type SiteCheckAction,
  type SiteDetection,
  type SiteLogPage,
  type SiteProcessRuntime,
  type SiteRuntime,
  type SitesProjectSection,
  type SitesRecipeState,
  type SitesRecipeSuggestion,
  toolData,
} from '@suite/contracts';
import { startLoopbackRouter } from '@suite/egress';
import type { OriginPort } from '@suite/rpc';

import { savedGrantsOf } from '#core/files';
import { readTextNoFollow } from '#core/files/read';
import { killPidTree } from '#core/jobs/process-tree';
import { readProjectFile } from '#core/projects/file';
import { isFolder } from '#core/projects/service';
import { programApprover, programHash } from '#core/programs/approve';
import { captureService } from '#core/capture/service';
import { laravelSupport } from '#core/capture/support';
import { runtimeInternals } from '#core/runtime/internals';
import { onLifecycle } from '#core/runtime/lifecycle';
import {
  discoverRuntimes,
  findPhp,
  isInsideDir,
  nodeSatisfies,
  phpSatisfies,
  phpVersion,
  registerPersonaLogins,
  registerSitePersonas,
  registerSiteTargets,
  registerSiteUrls,
  versionOutput,
} from '#core/runtimes';
import { captureHookFor } from '#core/capture/php/hook';
import { resolveEnvironmentTarget } from '#core/servers/environment-targets';
import { probeServer } from '#core/servers/probe';
import type { CoreServices } from '#core/services';
import type { SiteRecord, SiteRecordPatch } from '#core/store/types';
import { laravelLog } from './app-log';
import { siteHost } from './branches/names';
import { IMAGE_RUN_LOG } from './images/service';
import { imagesOf } from './images/wire';
import { RUN_LOG } from './branches/steps';
import { siteChecks } from './checks';
import { processTemplates, withCaptureHook } from './detect';
import { localhostNamesCheck } from './health/localhost';
import { MIGRATE_STATUS, migrationStatus, type MigrationsOutcome } from './health/migrations';
import { runsUnderWsl, wslPath } from './health/wsl';
import { processIdentity, processIdentityNow } from '#core/jobs/identity';
import { personaResolvers, runLogin } from './personas';
import { ensureRecipeApproved, recipeApproval } from './recipe/approval';
import { readSitesSection, saveSitesSection } from './recipe/section';
import { suggestRecipe } from './recipe/suggest';
import { createSiteLogs, type SiteLogs } from './logs';
import { crashLoopNotice } from './notices';
import { stoppedRuntime } from './machine';
import { createManagedService, installFromRung, type ManagedService } from './managed';
import { ENV_MAX_BYTES, nativeServiceOf } from './native/service';
import { detectManagers } from './managers';
import { answers, answersOnLoopback, LOOPBACK_PURPOSE, loopbackProbe } from './ports';
import {
  approvalContext,
  assignPorts,
  draftRecord,
  environmentFor,
  heldPorts,
  linkOf,
  uniqueSlug,
  withPatches,
} from './records';
import { commandFor } from './argv';
import { idleWatch } from './idle';
import { localUisOf } from './local-uis';
import { createSiteRouter, leafSlugs, siteNames, siteRoutes, type SiteRouter } from './router';
import { routerPages } from './router-pages';
import { isAlive, spawnSiteProcess } from './spawn';
import { trustProxiesCheck } from './health/trust-proxies';
import { sharesService, type SharesService } from './shares/service';
import { tunnelTokens } from './shares/tokens';
import { lanAddresses } from './shares/tools';
import { launchTunnel, toolConfigs, toolFinder } from './shares/tunnels';
import { siteCa, siteLeaves, type SiteCa } from './system/ca';
import type { SystemService } from './system/changes';
import { createSystemService } from './system/service';
import { createSupervisor, isTaskKey, type LaunchPlan } from './supervisor';
import { siteParity, type ParityService } from './parity';
import { siteTargetResolver, siteUrlResolver } from './targets';
import {
  copyEnvExample,
  ENV_TASK,
  isTaskAction,
  prepareEnv,
  taskKeyOf,
  taskPlan,
  taskSummary,
} from './tasks';
import {
  approvedLaunchPlan,
  commandPlan,
  launchPlan,
  processesOf,
  servedPort,
  urlPhase,
  siteContext,
  siteRuntime,
  sitesError,
  siteView,
  type ContextDeps,
  type SiteContext,
} from './view';

// The sites applet's core service (local sites design §4, §5), created on first use per core, like the code applet's.
// It keeps the records, builds each site's view from its folder, and runs processes through the one supervisor. On
// creation it re-adopts what the last core left running (§5.3) and registers the site-target resolver (§6.3); when a
// window goes away its log follows end, and when the core closes the supervisor stops every site (sites.stopOnQuit).
// Sites Phase 3 plan §3.1.3: it holds sites.managed.*, remembers the PHP and Node each process launched with (so a
// runtime in use isn't removed), and the php and node rungs' install actions install the ladder's own pick. A start
// first starts the native instances the site's .env points at (§3.3).

type Methods = typeof CORE_METHODS;
type CreateParams = ParsedParamsOf<Methods, 'sites.create'>;
type SitePatch = ParsedParamsOf<Methods, 'sites.update'>['patch'];

export interface SitesService {
  list(projectId: string | undefined): Promise<Site[]>;
  get(siteId: string): Promise<Site>;
  detect(rootPath: string): Promise<SiteDetection>;
  create(params: CreateParams, origin: OriginPort, signal: AbortSignal): Promise<Site>;
  update(siteId: string, patch: SitePatch, origin: OriginPort, signal: AbortSignal): Promise<Site>;
  remove(siteId: string): Promise<void>;
  start(
    siteId: string,
    process: string | undefined,
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<SiteRuntime>;
  restart(
    siteId: string,
    process: string | undefined,
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<SiteRuntime>;
  stop(siteId: string, process: string | undefined): Promise<void>;
  /** The health ladder (§10.4); `migrations` runs Check migrations first, after the ladder's `execute` approval. */
  checks(siteId: string, migrations: boolean, origin: OriginPort, signal: AbortSignal): Promise<SiteCheck[]>;
  /** A rung's one action (§10.4): a fix task's key to follow, null for the `.env` copy, or a managed install's id. */
  fixCheck(
    siteId: string,
    action: SiteCheckAction,
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<{ process: string | null; installId?: string }>;
  /** sites.recipe.get: the project file's `sites` section and what the next start must ask (§4.3, §10.1). */
  recipe(siteId: string): Promise<SitesRecipeState>;
  /** sites.recipe.save: writes the section into the main site's Project file; never stages or commits. */
  saveRecipe(siteId: string, section: SitesProjectSection): Promise<Site>;
  /** sites.recipe.suggest: a section from the main site's folder and the user's own processes; writes nothing. */
  suggestRecipe(siteId: string): Promise<SitesRecipeSuggestion>;
  readLog(siteId: string, process: string, before: number | undefined, limit: number): Promise<SiteLogPage>;
  followLog(siteId: string, process: string, origin: OriginPort): Promise<{ end: number }>;
  unfollowLog(siteId: string, process: string, origin: OriginPort): Promise<void>;
  clearLog(siteId: string, process: string): Promise<void>;

  // Core-internal, for run branch (branches/): not RPC methods.
  /** Starts the site's enabled processes; the branch plan's approval stands in for the ladder's `execute`. */
  launch(siteId: string): Promise<void>;
  /** Stops the site, then removes its record, its link and its logs. */
  forget(siteId: string): Promise<void>;
  view(record: SiteRecord): Promise<Site>;
  context(record: SiteRecord): Promise<SiteContext>;
  changed(siteId: string, reason: 'created' | 'updated' | 'removed'): void;
  logs: Pick<SiteLogs, 'open' | 'note' | 'pathOf'>;
  /** The `*.localhost` router: whether it listens (a branch plan's `noRouter`, the health ladder), and its retry. */
  router: Pick<SiteRouter, 'state' | 'retry'>;
  /** sites.managed.* (Phase 3 plan §3.1.3). */
  managed: ManagedService;
  /** The local CA (Phase 3 plan §3.2.3): made when HTTPS is first previewed, destroyed by Undo of the trust. */
  ca: SiteCa;
  /** System integration (Phase 3 plan §3.2): `.test` names, the CA's trust, ports 80 and 443. */
  system: SystemService;
  /** Sharing one running site (Phase 3 plan §3.4). */
  shares: SharesService;
  /** A site against its environment's server, by key names and PHP (Phase 3 plan §3.5). */
  parity: ParityService;
}

/** The root's common name (plan §3.2.3), naming the account and computer it was made on. */
function caSubject(): string {
  let account = 'user';
  try {
    account = userInfo().username;
  } catch {
    // No passwd entry (some containers): the generic name will do.
  }
  return `${brand.name} local sites CA (${account}@${hostname()})`.slice(0, 64);
}

const errorCode = (error: unknown) => (isSuiteError(error) ? error.code : undefined);

/** The SiteDetection part of what detection found. */
const detectionOf = ({ facts }: SiteContext): Omit<SiteDetection, 'processes' | 'managers'> => ({
  kind: facts.kind,
  docroot: facts.docroot,
  laravel: facts.laravel,
  phpConstraint: facts.phpConstraint,
  nodeConstraint: facts.nodeConstraint,
  packageManager: facts.packageManager,
  devScript: facts.devScript,
  vite: facts.vite,
  vendor: facts.vendor,
  nodeModules: facts.nodeModules,
  env: facts.env,
  database: facts.database,
});

const services = new WeakMap<CoreServices, SitesService>();

export function sitesService(core: CoreServices): SitesService {
  const existing = services.get(core);
  if (existing) return existing;
  const internals = runtimeInternals(core);
  const { store, events, logger } = core;
  const platform = process.platform;
  const gate = internals.egress;
  const logs = createSiteLogs({ dataDir: core.paths.dataDir, events });
  /** Per detected process its switch, and a preferred port when it takes one and has none yet (§5.1). */
  const withPorts = (saved: SiteRecord['processes'], templates: SiteContext['templates']) =>
    assignPorts(saved, templates, store.settings.get()['sites.basePort'], heldPorts(store.sites.list()));
  const environmentOf = async (projectId: string, key: string | undefined) =>
    environmentFor((await internals.projects.get(projectId)).environments, key);

  // §6.2: a picked binary runs only once approved (in sites.create or sites.update); its version is asked once.
  const pickedVersions = new Map<string, Promise<PhpRuntime | null>>();
  const picked = (binary: string): Promise<PhpRuntime | null> => {
    if (!store.programApprovals.has(programHash({ use: 'php', name: '', program: binary, args: [] })))
      return Promise.resolve(null);
    let found = pickedVersions.get(binary);
    if (!found) {
      found = phpVersion(binary).then((version) =>
        version === null ? null : { binary, version, source: 'picked', wrapper: null, usable: true },
      );
      pickedVersions.set(binary, found);
    }
    return found;
  };
  /** A branch site's main site, else the site itself: whose Project file holds the recipe, whose list it is (§10.1). */
  const mainOf = (record: SiteRecord): SiteRecord =>
    (record.branch && store.sites.get(record.branch.mainSiteId)) ?? record;
  /** The `sites` section of the main site's Project file: the last good copy when the file doesn't read now. */
  const recipeOf: ContextDeps['recipe'] = async (record) => {
    const main = mainOf(record);
    const key = { name: main.name, program: main.rootPath, branch: record.branch !== null };
    const project = main.projectId === null ? null : store.projects.get(main.projectId);
    if (project === null) return { read: { state: 'noProject', section: null, error: null }, key };
    const read = await readProjectFile(project.rootPath);
    return { read: readSitesSection(read.state === 'ok' ? read.file : project.data.lastGoodFile), key };
  };
  const contextDeps: ContextDeps = {
    runtimes: () => discoverRuntimes(),
    picked,
    recipe: recipeOf,
    approval: (lines, key) => recipeApproval(lines, key, store),
    platform,
  };
  const contextOf = (record: SiteRecord) => siteContext(record, contextDeps);

  const recordOf = (siteId: string): SiteRecord => {
    const record = store.sites.get(siteId);
    if (!record) throw suiteError('NOT_FOUND', `Site ${siteId} not found`);
    return record;
  };

  const runtimeOf =
    (siteId: string) =>
    (key: string): SiteProcessRuntime =>
      supervisor.runtime(siteId, key) ?? stoppedRuntime(logs.pathOf(siteId, key));
  /** The fix tasks that ran under this core: shown beside the site's processes (§10.4). */
  const tasksOf = (siteId: string): string[] => supervisor.keys(siteId).filter(isTaskKey);

  // sites.state goes out in order per site, each with the runtime as it is when it is built.
  const stateQueues = new Map<string, Promise<void>>();
  function broadcastState(siteId: string): void {
    // A woken site's route waits until it serves, or its start ended without serving (#347 B1).
    idle.progress(siteId);
    const next = (stateQueues.get(siteId) ?? Promise.resolve())
      .then(async () => {
        const record = store.sites.get(siteId);
        if (!record) return;
        const runtime = siteRuntime(
          processesOf(await contextOf(record)),
          runtimeOf(siteId),
          tasksOf(siteId),
          idle.isSuspended(siteId),
        );
        events.broadcast('sites.state', { siteId, runtime });
        router.refresh();
        // A share follows its site: stopped, or serving on another port, it ends.
        shares.siteChanged(siteId);
      })
      .catch((error: unknown) => logger.warn('Telling a site’s state failed', { code: errorCode(error) }));
    stateQueues.set(siteId, next);
  }

  function crashLoop(siteId: string, key: string): void {
    const record = store.sites.get(siteId);
    if (!record) return;
    try {
      internals.notifications.post(crashLoopNotice(record, key, store));
    } catch (error) {
      logger.warn('Posting a crash-loop notification failed', { code: errorCode(error) });
    }
  }

  /** The PHP and Node each process launched with under this core, by site and process (§3.1.3). */
  const launched = new Map<string, string[]>();
  const slotOf = (siteId: string, key: string) => `${siteId}\u0000${key}`;
  const runtimeFiles = (context: SiteContext): string[] =>
    [context.php.runtime?.binary, context.node?.runtime?.binary].filter((file) => file !== undefined);

  /** Capture and snapshot design §4.3 (WP 13.20c): a site whose capture is `full` starts its PHP with the hook. */
  async function hooked(context: SiteContext, key: string, plan: LaunchPlan): Promise<LaunchPlan> {
    const template = context.templates.find((candidate) => candidate.key === key);
    const hook = template === undefined ? null : await captureHookFor(core, context.record.id);
    return template === undefined || hook === null
      ? plan
      : withCaptureHook(plan, template, context.facts, context.record.rootPath, hook, platform);
  }

  const probe = loopbackProbe(gate, LOOPBACK_PURPOSE);
  const supervisor = createSupervisor({
    store,
    logs,
    plan: async (siteId, key) => {
      const context = await contextOf(recordOf(siteId));
      const plan = isTaskKey(key)
        ? taskPlan(context, key, platform)
        : await hooked(context, key, approvedLaunchPlan(context, key, platform));
      launched.set(slotOf(siteId, key), runtimeFiles(context));
      return plan;
    },
    spawn: spawnSiteProcess,
    stopTree: killPidTree,
    isAlive,
    probe,
    answers: (port) => answersOnLoopback(gate, LOOPBACK_PURPOSE, port),
    identity: (pid) => processIdentity(pid, platform),
    identityNow: (pid) => processIdentityNow(pid, platform),
    changed: broadcastState,
    crashLoop,
    platform,
  });
  // The local CA (Phase 3 plan §3.2.3): its intermediate key is sealed and opened through main's secrets.
  const ca = siteCa({
    store,
    encrypt: (plaintext) => core.secrets.encrypt(plaintext),
    decrypt: async ({ ciphertext }) => (await core.main.main.secrets.decrypt({ ciphertext })).plaintext,
    now: () => new Date(),
    subject: caSubject,
  });
  const leaves = siteLeaves(ca);
  const testNames = () => store.siteSystemChanges.get('testNames');
  // The `*.localhost` router (sites Phase 2 plan §3.2): it starts with the first running site and follows every site's
  // state; each site's routes are its served port on 127.0.0.1. Phase 3: its `.test` name too while the change covers
  // it, and HTTPS with the CA's leaves while the CA is trusted.
  const router = createSiteRouter({
    start: startLoopbackRouter,
    port: () => store.settings.get()['sites.routerPort'],
    httpsPort: () =>
      store.siteSystemChanges.get('caTrust') !== null && store.siteCa.get() !== null
        ? store.settings.get()['sites.httpsPort']
        : null,
    certs: () => leaves.certs(leafSlugs(store)),
    pages: routerPages,
    routes: () => siteRoutes(store, servingPort, testNames(), (siteId) => idle.wakes(siteId)),
    logger,
  });
  // Idle-suspend (Phase 3 plan §3.6, Q16): a site the router served nothing for sites.idleMinutes is stopped, and a
  // request wakes it, only through the approved launch plan with nothing to ask.
  const idle = idleWatch({
    minutes: () => store.settings.get()['sites.idleMinutes'],
    listening: () => router.state().state === 'listening',
    running: () =>
      store.sites
        .list()
        .filter((record) => servedPort(runtimeOf(record.id)) !== null)
        .map((record) => record.id),
    busy: (siteId) =>
      ['on', 'starting'].includes(shares.shareOf(siteId)?.state ?? '') ||
      store.sites.get(siteId)?.branch?.run?.state === 'running' ||
      tasksOf(siteId).some((key) => supervisor.runtime(siteId, key)?.state === 'running'),
    phase: (siteId) => urlPhase(runtimeOf(siteId)),
    suspend: (siteId) => supervisor.stop(siteId),
    start: async (siteId) => {
      const record = store.sites.get(siteId);
      // A protected environment asks before a start: a request has no window to ask in.
      if (!record || (await internals.protection.effective(approvalContext(record))).protected) return false;
      const { keys, context } = await startable(siteId, undefined);
      const own = (key: string) => context.templates.some((t) => t.key === key && t.origin !== 'detected');
      // A recipe changed since its approval would ask too: nothing starts.
      if (context.recipe.approval !== 'approved' && keys.some(own)) return false;
      await supervisor.start(siteId, keys);
      return true;
    },
    siteOf: (host) =>
      store.sites.list().find((record) => siteNames(record, store, testNames()).router.includes(host))?.id ??
      null,
    changed: () => router.refresh(),
    now: () => Date.now(),
  });
  router.onActivity((hosts) => idle.touch(hosts));
  router.onWake((host) => void idle.wake(host));
  // #886's follow-up: the web UIs of the native instances that are up, and of the generated services the core last saw
  // running, behind the router's Host check.
  const uis = localUisOf(core);
  uis.onChange(() => router.setLocalUis(uis.all()));
  router.onLocalUi((event) => {
    if ('error' in event) logger.warn('A local web UI could not listen', { id: event.id, code: event.error });
  });
  if (uis.all().length > 0) router.setLocalUis(uis.all());
  // Capture (capture and snapshot design §4.2, §4.5): the router records the sites whose capture is on, and the
  // capture service keeps each site's mode. The app side records only a Laravel site whose web process {brand} runs
  // with its own PHP; changing it restarts the site's running PHP processes, which start with or without the hook.
  const capture = captureService(core);
  capture.attach(
    {
      setCapture: (sites, bodyBytes) => router.setCapture(sites, bodyBytes),
      onCaptured: (listener) => router.onCaptured(listener),
    },
    {
      hosts: (record) => siteNames(record, store, testNames()).router,
      async appSupport(record) {
        const context = await contextOf(record);
        if (context.facts.kind !== 'laravel') return 'notLaravel';
        if (context.templates.find((template) => template.key === 'web')?.argv[0] !== '{php}')
          return 'notRunHere';
        return laravelSupport(record.rootPath);
      },
      async restartPhp(siteId) {
        const context = await contextOf(recordOf(siteId));
        const live = (key: string) =>
          ['starting', 'running', 'restarting'].includes(supervisor.runtime(siteId, key)?.state ?? '');
        const keys = context.templates
          .filter((template) => template.argv[0] === '{php}' && live(template.key))
          .map((template) => template.key);
        if (keys.length === 0) return;
        await supervisor.stop(siteId, keys);
        await supervisor.start(siteId, keys);
      },
    },
  );
  /** An image site's container port on 127.0.0.1 (2.73.0), once started; hoisted, as the router reads it. */
  function imagePort(siteId: string): number | null {
    const record = store.sites.get(siteId);
    return record?.image ? imagesOf(core).portOf(record) : null;
  }
  /** The port a site serves on 127.0.0.1, its container's or its web process's; hoisted, as the router reads it. */
  function servingPort(siteId: string): number | null {
    return imagePort(siteId) ?? servedPort(runtimeOf(siteId));
  }
  // A serving site's URL is the router's while it listens, else its direct one: each change of the router's state
  // changes theirs (dev run 2026-11-15, SITES-5: a window that loaded a site before the router listened kept its
  // direct URL).
  router.onState(() => {
    for (const record of store.sites.list())
      if (servingPort(record.id) !== null)
        events.broadcast('sites.changed', { siteId: record.id, reason: 'updated' });
  });
  /** A site's URL on the router, or null while the router doesn't listen. */
  const routedUrl = (record: SiteRecord): string | null =>
    router.urlFor(siteHost(record, store), siteNames(record, store, testNames()).test[0] ?? null);
  // Sharing (Phase 3 plan §3.4): listeners in the router's worker, tools as argv, tokens sealed by main.
  const shares = sharesService({
    store,
    servedPort: (siteId) => servedPort(runtimeOf(siteId)),
    router,
    findTool: toolFinder(core.paths.dataDir, platform),
    tokens: tunnelTokens({
      store,
      encrypt: (plaintext) => core.secrets.encrypt(plaintext),
      decrypt: async ({ ciphertext }) => (await core.main.main.secrets.decrypt({ ciphertext })).plaintext,
    }),
    launch: launchTunnel(logs, platform),
    gate,
    approve: (request, origin, signal, prompt) =>
      internals.protection.requireApproval(request, origin, signal, prompt),
    identity: (pid) => processIdentity(pid, platform),
    kill: (pid) => killPidTree(pid),
    addresses: () => lanAddresses(networkInterfaces()),
    changed: (siteId) => events.broadcast('sites.changed', { siteId, reason: 'updated' }),
    notify(record, title, body) {
      try {
        internals.notifications.post({
          applet: 'sites',
          level: 'info',
          title: title.slice(0, 200),
          body,
          link: null,
          projectId: record.projectId,
          environmentKey: record.environmentKey,
        });
      } catch (error) {
        logger.warn('Posting a share notification failed', { code: errorCode(error) });
      }
    },
    ...toolConfigs(core.paths.dataDir),
    newId: () => randomUUID(),
  });
  // A share never resumes: a tool left running by the last core is killed, if it is still itself.
  void shares
    .cleanOrphans()
    .catch((error: unknown) =>
      logger.warn('Ending the last session’s shares failed', { code: errorCode(error) }),
    );
  /** sites.changed, and the router's table: a site came, went, or changed its name or URL. */
  function announce(siteId: string, reason: 'created' | 'updated' | 'removed'): void {
    events.broadcast('sites.changed', { siteId, reason });
    router.refresh();
    // Its router names, its root and its mode may have changed; a removed site's records go with it.
    if (reason === 'removed') capture.forget(siteId);
    capture.sync();
  }
  // System integration (Phase 3 plan §3.2): a change re-routes every site (its `.test` name) and changes its URL.
  const system = createSystemService(core, platform, ca, (kind) => {
    events.broadcast('sites.system.changed', { kind });
    for (const record of store.sites.list()) announce(record.id, 'updated');
  });
  void system
    .start()
    .catch((error: unknown) =>
      logger.warn('Starting the .test responder failed', { code: errorCode(error) }),
    );
  // A branch run the last core didn't finish ended with it (§9.1).
  for (const record of store.sites.list())
    if (record.branch?.run?.state === 'running')
      store.sites.update(record.id, {
        branch: { ...record.branch, run: { ...record.branch.run, state: 'cancelled' } },
      });
  // What runs from the last session is adopted before anything here starts, stops or reads a process.
  const ready = supervisor
    .adopt()
    .catch((error: unknown) => logger.warn('Re-adopting site processes failed', { code: errorCode(error) }));
  /**
   * Whether a running process uses a file inside `dir`: the runtimes it launched with, or for one re-adopted from the
   * last core (no launch here), its site's runtimes now.
   */
  async function usesRuntime(dir: string): Promise<boolean> {
    for (const record of store.sites.list()) {
      const live = supervisor.keys(record.id).filter((key) => {
        const state = supervisor.runtime(record.id, key)?.state;
        return state !== undefined && state !== 'stopped' && state !== 'crashed';
      });
      if (live.length === 0) continue;
      const files = live.flatMap((key) => launched.get(slotOf(record.id, key)) ?? []);
      if (live.some((key) => !launched.has(slotOf(record.id, key))))
        files.push(...(await contextOf(record).then(runtimeFiles, () => [])));
      if (files.some((file) => isInsideDir(dir, file))) return true;
    }
    return false;
  }
  // Made with the sites service, so what the last core left running is re-adopted at once.
  const native = nativeServiceOf(core);
  const managed = createManagedService({
    dataDir: core.paths.dataDir,
    gate,
    events,
    logger,
    platform,
    arch: process.arch,
    // A site's process, or a native instance (§3.3).
    inUse: async (dir) => native.uses(dir) || (await usesRuntime(dir)),
    changed: () => void discoverRuntimes({ refresh: true }).catch(() => undefined),
  });
  const unregister = registerSiteTargets(siteTargetResolver({ store, context: contextOf, platform }));
  onLifecycle(core, {
    releaseOrigin: (origin) => logs.releaseOrigin(origin),
    close: () => {
      supervisor.close();
      logs.close();
      unregister();
      idle.stop();
      capture.close();
      void shares.close();
      void router.close();
      void system.close();
    },
  });

  // An image site's container is read by its name each time (briefly cached): a reboot shows it stopped.
  const viewOf = async (record: SiteRecord): Promise<Site> =>
    siteView(
      await contextOf(record),
      runtimeOf(record.id),
      routedUrl(record),
      tasksOf(record.id),
      shares.shareOf(record.id),
      idle.isSuspended(record.id),
      record.image ? await imagesOf(core).alive(record) : false,
    );
  // Review Phase 3 plan §3.1.1: `review`'s window opens a branch site where its view says it serves.
  onLifecycle(core, { close: registerSiteUrls(siteUrlResolver({ store, view: viewOf })) });
  // §3.6: the personas a site lists, and a persona's login URL, run behind the same approvals as a start.
  const personas = personaResolvers({
    store,
    context: contextOf,
    servingUrl: async (record) => (await viewOf(record)).url,
    approve: async (context, persona, origin, signal) => {
      await approveRun(
        context.record,
        `Sign in to ${context.record.name} as ${persona.label}`,
        origin,
        signal,
      );
      await ensureRecipeApproved(
        context.recipe.lines,
        context.recipe.key,
        { windowId: origin.windowId, signal },
        core,
      );
    },
    run: runLogin,
    platform,
  });
  onLifecycle(core, { close: registerSitePersonas(personas.personas) });
  onLifecycle(core, { close: registerPersonaLogins(personas.login) });

  // The health ladder's state (§10.4): the *.localhost lookup once per core, and each site's last Check migrations.
  const localhostNames = localhostNamesCheck();
  const migrationResults = new Map<string, MigrationsOutcome>();
  /** The Check migrations each site runs now: a second press joins it, and starts no second PHP. */
  const migrationChecks = new Map<string, Promise<void>>();

  /**
   * ROB-121: a folder the caller names is used only when it is a Project's root (trusted as stored) or the user chose
   * it, and then as the real path the grant check resolved, so a link changed later can't move the site.
   */
  async function chosenRoot(rootPath: string): Promise<string> {
    if (!path.isAbsolute(rootPath))
      throw suiteError('INVALID_INPUT', 'A site folder must be an absolute path');
    const root = path.resolve(rootPath);
    if (store.projects.byRoot(root) !== null) return root;
    return savedGrantsOf(core).require(
      'project',
      root,
      'Choose the folder again with Add site’s Choose folder…',
    );
  }

  /** '' and detected runtimes need no approval; a binary the user picked is approved once and must run (§6.2). */
  async function checkedPhp(setting: string, origin: OriginPort, signal: AbortSignal): Promise<string> {
    if (setting === '' || (await discoverRuntimes()).php.some((php) => php.binary === setting))
      return setting;
    try {
      const found = await findPhp(setting, programApprover({ windowId: origin.windowId, signal }, core));
      return found!.binary;
    } catch (error) {
      if (isSuiteError(error) && error.code === 'TOOL_NOT_FOUND')
        throw sitesError('TOOL_NOT_FOUND', error.message, 'phpNotFound', error.hint, toolData('php'));
      throw error;
    }
  }

  /**
   * The processes a start acts on, refused with a reason before anything runs (§5.1 step 1); preferred ports a newer
   * detection needs are handed out first.
   */
  async function startable(
    siteId: string,
    process: string | undefined,
  ): Promise<{ record: SiteRecord; keys: string[]; context: SiteContext }> {
    await ready;
    let record = recordOf(siteId);
    if (record.image)
      throw suiteError(
        'INVALID_INPUT',
        `${record.name} runs its image's container: run the image again to restart it`,
      );
    const context = await contextOf(record);
    if (context.missing)
      throw sitesError('IO_ERROR', `The folder of ${record.name} is gone`, 'folderMissing');
    const processes = withPorts(record.processes, context.templates);
    if (JSON.stringify(processes) !== JSON.stringify(record.processes))
      record = store.sites.update(siteId, { processes });
    const current = { ...context, record };
    const keys =
      process !== undefined
        ? [process]
        : processesOf(current)
            .filter((candidate) => candidate.enabled)
            .map((candidate) => candidate.key);
    for (const key of keys) launchPlan(current, key, platform);
    return { record, keys, context: current };
  }

  /**
   * §10.1: before a start runs a command from the recipe or the user's own settings, main's box approves the site's
   * whole list once (a decline rejects PROMPT_CANCELLED, and nothing starts). Detected commands never ask.
   */
  async function approveRecipe(
    context: SiteContext,
    keys: readonly string[],
    origin: OriginPort,
    signal: AbortSignal,
  ) {
    const own = context.templates.some(
      (template) => keys.includes(template.key) && template.origin !== 'detected',
    );
    if (own)
      await ensureRecipeApproved(
        context.recipe.lines,
        context.recipe.key,
        { windowId: origin.windowId, signal },
        core,
      );
  }

  /** The ladder's `execute` rung for something the site runs: a start, a fix task, Check migrations. */
  async function approveRun(record: SiteRecord, summary: string, origin: OriginPort, signal: AbortSignal) {
    await internals.protection.requireApproval(
      {
        applet: 'sites',
        riskClass: 'execute',
        target: record.name,
        context: approvalContext(record),
        summary,
      },
      origin,
      signal,
    );
  }

  async function runtimeNow(siteId: string): Promise<SiteRuntime> {
    return siteRuntime(
      processesOf(await contextOf(recordOf(siteId))),
      runtimeOf(siteId),
      tasksOf(siteId),
      idle.isSuspended(siteId),
    );
  }

  /**
   * Check migrations (§10.4, Q6): `artisan migrate:status` boots the app, so it runs only when the user asks, after
   * the `execute` approval, and only its count is kept. Without a PHP that can run it, nothing runs. A press while
   * one runs joins it (and shares its outcome, or its cancel), so one site never runs two.
   */
  function checkMigrations(context: SiteContext, origin: OriginPort, signal: AbortSignal): Promise<void> {
    const { record } = context;
    const running = migrationChecks.get(record.id);
    if (running) return running;
    let plan: ReturnType<typeof commandPlan>;
    try {
      plan = commandPlan(context, MIGRATE_STATUS, platform, true);
    } catch {
      return Promise.resolve();
    }
    const check = (async () => {
      await approveRun(record, `Check the migrations of ${record.name}`, origin, signal);
      const [program = '', ...args] = plan.argv;
      const options = { cwd: record.rootPath, env: plan.baseEnv, signal };
      migrationResults.set(record.id, await migrationStatus(commandFor(program, args, platform), options));
    })().finally(() => migrationChecks.delete(record.id));
    migrationChecks.set(record.id, check);
    return check;
  }

  /** A Laravel site's app log, as a read-only source of its logs (§10.4). */
  async function laravelOf(record: SiteRecord): Promise<boolean> {
    if ((await contextOf(record)).facts.kind !== 'laravel') return false;
    logs.external(record.id, APP_LOG, laravelLog(record.rootPath));
    return true;
  }

  /**
   * NOT_FOUND unless the site has (or runs) that process. A branch site's run log (RUN_LOG) can be read and followed
   * too (`log`), but it is no process: it can't be stopped, which would give the supervisor a slot for it, or cleared.
   */
  async function checkProcess(siteId: string, key: string, log = false): Promise<void> {
    const record = recordOf(siteId);
    if (supervisor.runtime(siteId, key) !== null) return;
    if (log && key === RUN_LOG && record.branch !== null) return;
    if (log && key === IMAGE_RUN_LOG && record.image) return;
    if (log && key === APP_LOG && (await laravelOf(record))) return;
    if (!(await contextOf(record)).templates.some((template) => template.key === key))
      throw suiteError('NOT_FOUND', `${record.name} has no process ${key}`);
  }

  const service: SitesService = {
    async list(projectId) {
      await ready;
      if (projectId !== undefined && store.projects.get(projectId) === null)
        throw suiteError('NOT_FOUND', `Project ${projectId} not found`);
      const records = store.sites.list();
      // A branch site comes right after its main site.
      const ids = new Set(records.map((record) => record.id));
      const underMain = (record: SiteRecord) => record.branch !== null && ids.has(record.branch.mainSiteId);
      const tops = records.filter((record) => !underMain(record));
      const ordered = [
        ...tops.filter((record) => projectId !== undefined && record.projectId === projectId),
        ...tops.filter((record) => projectId === undefined || record.projectId !== projectId),
      ].flatMap((top) => [
        top,
        ...records.filter((record) => record.branch?.mainSiteId === top.id && underMain(record)),
      ]);
      return Promise.all(ordered.map(viewOf));
    },

    async get(siteId) {
      await ready;
      return viewOf(recordOf(siteId));
    },

    async detect(rootPath) {
      const root = await chosenRoot(rootPath);
      const [context, managers] = await Promise.all([
        contextOf(draftRecord(root)),
        detectManagers(root, homedir(), platform),
      ]);
      const processes = processesOf({
        ...context,
        record: { ...context.record, processes: withPorts({}, context.templates) },
      });
      return { ...detectionOf(context), processes, managers };
    },

    async create(params, origin, signal) {
      const root = await chosenRoot(params.rootPath);
      if (!(await isFolder(root)))
        throw sitesError('IO_ERROR', `There is no folder at ${root}`, 'folderMissing');
      // A folder has one site: the refusal names it, with what to do (hunt 7 S8), not INVALID_INPUT's generic step.
      const taken = () => {
        const site = store.sites.list().find((record) => record.branch === null && record.rootPath === root);
        if (site)
          throw suiteError('INVALID_INPUT', `${site.name} serves ${root} already`, {
            hint: `Open ${site.name} in the sidebar: a folder has one site.`,
          });
      };
      taken();
      const projectId = params.projectId ?? null;
      const environmentKey =
        projectId === null ? null : await environmentOf(projectId, params.environmentKey);
      const phpSetting = await checkedPhp(params.phpSetting ?? '', origin, signal);
      const name = params.name ?? draftRecord(root).name;
      const { templates } = await contextOf(draftRecord(root, phpSetting));
      const assigned = withPorts({}, templates);
      const patched = params.processes ? withPatches(assigned, templates, params.processes, name) : assigned;
      // A process of the user's own that takes a port gets its preferred port too.
      const processes = withPorts(
        patched,
        (await contextOf({ ...draftRecord(root, phpSetting), processes: patched })).templates,
      );
      taken();
      const record = store.sites.insert({
        name,
        slug: uniqueSlug(name, store.sites.list()),
        rootPath: root,
        projectId,
        environmentKey,
        phpSetting,
        processes,
        branch: null,
      });
      if (environmentKey !== null) {
        try {
          await internals.projects.link(linkOf(projectId!, environmentKey, record.id));
        } catch (error) {
          store.sites.remove(record.id);
          throw error;
        }
      }
      announce(record.id, 'created');
      return viewOf(record);
    },

    async update(siteId, patch, origin, signal) {
      const record = recordOf(siteId);
      const next: SiteRecordPatch = {};
      if (patch.name !== undefined) {
        next.name = patch.name;
        next.slug = uniqueSlug(patch.name, store.sites.list(), siteId);
      }
      if (patch.environmentKey !== undefined) {
        if (record.projectId === null)
          throw suiteError('INVALID_INPUT', 'Only a site of a Project has an environment');
        next.environmentKey = await environmentOf(record.projectId, patch.environmentKey);
      }
      if (patch.phpSetting !== undefined)
        next.phpSetting = await checkedPhp(patch.phpSetting, origin, signal);
      if (patch.processes !== undefined) {
        const patched = withPatches(
          record.processes,
          (await contextOf(record)).templates,
          patch.processes,
          record.name,
        );
        // A process of the user's own that takes a port gets its preferred port now.
        next.processes = withPorts(patched, (await contextOf({ ...record, processes: patched })).templates);
      }
      const updated = store.sites.update(siteId, next);
      if (next.environmentKey !== undefined && next.environmentKey !== record.environmentKey) {
        const projectId = record.projectId!;
        if (record.environmentKey !== null)
          internals.projects.unlink(linkOf(projectId, record.environmentKey, siteId));
        await internals.projects.link(linkOf(projectId, next.environmentKey!, siteId));
      }
      announce(siteId, 'updated');
      return viewOf(updated);
    },

    async remove(siteId) {
      await ready;
      const record = recordOf(siteId);
      if (record.branch !== null)
        throw suiteError('INVALID_INPUT', `${record.name} is a branch site: remove it with its plan`);
      // An image site's container and its volumes go first (2.73.0).
      if (record.image) await imagesOf(core).remove(record);
      await service.forget(siteId);
    },

    async start(siteId, process, origin, signal) {
      const { record, keys, context } = await startable(siteId, process);
      await approveRun(record, `Start ${record.name}`, origin, signal);
      await approveRecipe(context, keys, origin, signal);
      // §3.3: the native instances its .env points at start first.
      await native.ensureFor(record, origin, signal);
      await supervisor.start(siteId, keys);
      idle.started(siteId);
      return runtimeNow(siteId);
    },

    async restart(siteId, process, origin, signal) {
      const { record, keys, context } = await startable(siteId, process);
      await approveRun(record, `Restart ${record.name}`, origin, signal);
      await approveRecipe(context, keys, origin, signal);
      await native.ensureFor(record, origin, signal);
      await supervisor.stop(siteId, process === undefined ? undefined : [process]);
      await supervisor.start(siteId, keys);
      idle.started(siteId);
      return runtimeNow(siteId);
    },

    async stop(siteId, process) {
      await ready;
      if (process !== undefined) await checkProcess(siteId, process);
      else recordOf(siteId);
      // A site the user stopped is no longer suspended: a request never starts it.
      idle.forget(siteId);
      await supervisor.stop(siteId, process === undefined ? undefined : [process]);
    },

    async checks(siteId, migrations, origin, signal) {
      await ready;
      const record = recordOf(siteId);
      let context = await contextOf(record);
      if (migrations && context.facts.kind === 'laravel') {
        await checkMigrations(context, origin, signal);
        context = await contextOf(recordOf(siteId));
      }
      const routed = routedUrl(context.record);
      const { facts } = context;
      const site = siteView(
        context,
        runtimeOf(siteId),
        routed,
        tasksOf(siteId),
        shares.shareOf(siteId),
        idle.isSuspended(siteId),
      );
      // Read only when the site is reached through a proxy: the router's HTTPS, or a share.
      const proxied = site.url?.startsWith('https:') === true || site.share?.state === 'on';
      return siteChecks(
        {
          site,
          trustProxies: site.kind === 'laravel' && proxied ? await trustProxiesCheck(record.rootPath) : null,
          facts,
          wslPath: wslPath(record.rootPath, platform, await runsUnderWsl(platform)),
          router: router.state(),
          migrations: migrationResults.get(siteId) ?? null,
          installable: {
            php: await managed.installable('php', (version) => phpSatisfies(version, facts.phpConstraint)),
            node: await managed.installable('node', (version) =>
              nodeSatisfies(version, facts.nodeConstraint),
            ),
          },
        },
        {
          answers: (host, port) => answers(gate, LOOPBACK_PURPOSE, host, port),
          free: probe,
          // The ladder's refresh with Check migrations asks the resolver again.
          localhostNames: () => localhostNames(migrations),
        },
      );
    },

    async fixCheck(siteId, action, origin, signal) {
      await ready;
      const record = recordOf(siteId);
      // Phase 3 (§3.1.3): only what the site's rung offers, from the folder as it reads now; the renderer names no
      // version.
      if (action === 'installPhp' || action === 'installNode') {
        const context = await contextOf(record);
        const site = siteView(context, runtimeOf(siteId), routedUrl(context.record), tasksOf(siteId));
        return installFromRung(action, site, context.facts, managed);
      }
      if (action === 'prepareEnv') {
        // Q15: .env from .env.example, then key:generate only on the .env this call created.
        const context = await contextOf(record);
        taskPlan(context, ENV_TASK, platform);
        const present = await lstat(path.join(record.rootPath, '.env')).then(
          () => true,
          () => false,
        );
        if (present)
          throw suiteError('INVALID_INPUT', `${record.name} has a .env already: nothing is changed`);
        await approveRun(
          record,
          `Create .env in ${record.name} from .env.example, then run php artisan key:generate on that new file.`,
          origin,
          signal,
        );
        let started: string | null = null;
        await prepareEnv(record.rootPath, async () => {
          await supervisor.start(siteId, [ENV_TASK]);
          started = ENV_TASK;
        });
        announce(siteId, 'updated');
        return { process: started };
      }
      if (!isTaskAction(action)) {
        await copyEnvExample(record.rootPath);
        announce(siteId, 'updated');
        return { process: null };
      }
      const key = taskKeyOf(action);
      // Refused before anything is asked when there is nothing to install, or no composer or package manager.
      const context = await contextOf(record);
      taskPlan(context, key, platform);
      await approveRun(
        record,
        taskSummary(action, record.name, context.facts.packageManager),
        origin,
        signal,
      );
      await supervisor.start(siteId, [key]);
      return { process: key };
    },

    async recipe(siteId) {
      await ready;
      const { recipe } = await contextOf(recordOf(siteId));
      return { ...recipe.read, approval: recipe.approval, commands: recipe.lines };
    },

    async saveRecipe(siteId, section) {
      await ready;
      const main = mainOf(recordOf(siteId));
      if (main.projectId === null)
        throw sitesError(
          'INVALID_INPUT',
          `${main.name} has no Project to keep a recipe in`,
          'noProject',
          'Add the site to a Project first.',
        );
      const project = await internals.projects.get(main.projectId);
      await saveSitesSection(project, section);
      events.broadcast('projects.changed', { projectId: project.id, reason: 'file' });
      // A command of the user's own that the file now holds is the file's: the personal copy goes.
      const processes = { ...main.processes };
      let moved = false;
      for (const [key, setting] of Object.entries(processes)) {
        const entry = section.processes?.[key];
        if (setting.run && entry && JSON.stringify(entry.run) === JSON.stringify(setting.run)) {
          processes[key] = { enabled: setting.enabled, preferredPort: setting.preferredPort };
          moved = true;
        }
      }
      if (moved) store.sites.update(main.id, { processes });
      announce(main.id, 'updated');
      return viewOf(recordOf(siteId));
    },

    async suggestRecipe(siteId) {
      await ready;
      // The recipe is the main checkout's, so it is suggested from the main site's folder and processes (§10.1).
      const main = mainOf(recordOf(siteId));
      const { facts } = await contextOf(main);
      return suggestRecipe(main.rootPath, processTemplates(facts, platform), main.processes);
    },

    async readLog(siteId, process, before, limit) {
      await checkProcess(siteId, process, true);
      return logs.read(siteId, process, before, limit);
    },

    async followLog(siteId, process, origin) {
      await checkProcess(siteId, process, true);
      return logs.follow(siteId, process, origin);
    },

    async unfollowLog(siteId, process, origin) {
      await checkProcess(siteId, process, true);
      logs.unfollow(siteId, process, origin);
    },

    async clearLog(siteId, process) {
      if (process === APP_LOG && (await laravelOf(recordOf(siteId))))
        throw sitesError(
          'INVALID_INPUT',
          `The Laravel log of ${recordOf(siteId).name} is the app’s own, so it is only read here`,
          'readOnlyLog',
        );
      await checkProcess(siteId, process);
      await logs.clear(siteId, process);
    },

    async launch(siteId) {
      const { keys, context } = await startable(siteId, undefined);
      // No window asks here: a command from the recipe runs only when main's box approved its list (the branch run's
      // box, plan §2 choice 4); otherwise the site's first start asks for it.
      const approved = context.recipe.approval !== 'needed';
      const own = (key: string) => context.templates.some((t) => t.key === key && t.origin !== 'detected');
      await supervisor.start(siteId, approved ? keys : keys.filter((key) => !own(key)));
      idle.started(siteId);
    },

    async forget(siteId) {
      await ready;
      // A share never outlives its site.
      await shares.stop(siteId);
      idle.forget(siteId);
      await supervisor.forget(siteId);
      const file = store.sites.get(siteId)?.branch?.database?.file ?? null;
      store.sites.remove(siteId);
      // §9.1: the SQLite file a branch run made was granted for as long as its site held it (the review of #270).
      if (file !== null) savedGrantsOf(core).revoke('database', file);
      internals.projects.targetRemoved('sites', 'site', siteId);
      await logs.removeSite(siteId);
      stateQueues.delete(siteId);
      migrationResults.delete(siteId);
      announce(siteId, 'removed');
    },

    view: viewOf,
    context: contextOf,
    changed: announce,
    logs,
    router,
    managed,
    ca,
    system,
    shares,
    parity: siteParity({
      site: ({ projectId, environmentKey, siteId }) => {
        const mains = store.sites.list().filter((r) => r.projectId === projectId && r.branch === null);
        const record =
          siteId !== undefined
            ? store.sites.get(siteId)
            : (mains.find((r) => r.environmentKey === environmentKey) ?? mains[0]);
        return record?.projectId === projectId ? record : null;
      },
      readEnv: (rootPath) => readTextNoFollow(path.join(rootPath, '.env'), ENV_MAX_BYTES),
      localPhp: async ({ id }) => {
        const runtime = (await contextOf(recordOf(id))).php.runtime;
        // A wrapper is never run (local sites design §6.1).
        return runtime?.usable === true && runtime.wrapper === null ? runtime : null;
      },
      modules: (binary) => versionOutput(binary, ['-m']),
      servers: async ({ projectId, environmentKey }) =>
        (await internals.projects.resolve(projectId, environmentKey)).links
          .filter((link) => link.applet === 'shared' && link.kind === 'server')
          .map((link) => ({ id: link.targetId, name: link.name }))
          .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
      target: (query) => resolveEnvironmentTarget(core, query),
      open: (serverId, origin, signal) => internals.servers.open(serverId, origin, signal, 'sites'),
      cliPhp: async (session, signal) =>
        (await probeServer(session, signal)).php.find((php) => php.cliDefault)?.version ?? null,
      logger,
    }),
  };
  services.set(core, service);
  return service;
}
