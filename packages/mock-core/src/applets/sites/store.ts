import { brand } from '@suite/brand';
import {
  SitesProjectSectionSchema,
  suiteError,
  TASK_PROCESS_PREFIX,
  type ApprovalContext,
  type ProjectEnvironment,
  type Site,
  type SiteBranch,
  type SiteImage,
  type SiteLogLine,
  type SiteProcess,
  type SiteProcessRuntime,
  type SiteRecipeSummary,
  type SiteRuntime,
  type SitesProjectSection,
  type SitesReason,
  type SiteState,
  type SuiteErrorCode,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { fakeFolder, projectFileAt } from '#mock-core/runtime/projects';
import type { MockState } from '#mock-core/runtime/state';
import { detectedProcesses, phpRuntimes, pickPhp, siteFolder, nodeRuntimes } from './detect';
import type { FakeSiteFolder } from './fixtures';
import { phase3Of } from './phase3-state';

// The sites applet's state in the mock (local sites design §4.4): the site records (persisted as the `sites` slice),
// what runs now, each process's log, the windows that follow a log, and the timers that play processes and runs.

export const SITES_SLICE = 'sites';

/** A site's personal record: the app store's `sites` row. */
export interface SiteRecord {
  id: string;
  name: string;
  slug: string;
  rootPath: string;
  projectId: string | null;
  environmentKey: string | null;
  phpSetting: string;
  /**
   * Per process: the user's switch and the preferred port handed out at creation; `run` and `port` make it the user's
   * own (a personal process, §10.1).
   */
  processes: Record<
    string,
    { enabled: boolean; preferredPort: number | null; run?: string[]; port?: boolean }
  >;
  branch: SiteBranch | null;
  /** 2.73.0: an image site's image (images.ts); absent for any other site. */
  image?: SiteImage | null;
  /** Whether an image site's container runs: from its health check until the mock's `stopImage` (a reboot). */
  imageRunning?: boolean;
}

export interface LogBuffer {
  lines: SiteLogLine[];
  end: number;
  rotated: boolean;
  /** Following windows (by origin id) whose next event says `reset`. */
  resets: Set<string>;
}

export interface SitesStore {
  readonly records: Map<string, SiteRecord>;
  /** What runs now, per site, then process key. */
  readonly runtime: Map<string, Map<string, SiteProcessRuntime>>;
  /** Per `<siteId>/<process>`. */
  readonly logs: Map<string, LogBuffer>;
  readonly follows: Map<string, Map<string, OriginPort>>;
  /** Timers that play a process, per `<siteId>/<process>`. */
  readonly timers: Map<string, Set<ReturnType<typeof setTimeout>>>;
  /** Recipe command lists main's box approved (§10.1), by recipeKey. */
  readonly approvals: Set<string>;
  /** Compose services' states, per main site, then service (§8). */
  readonly services: Map<string, Map<string, { state: 'running' | 'stopped'; startedHere: boolean }>>;
  /** {brand}'s generated services, per main site: kind and host ports. */
  readonly generated: Map<
    string,
    { kind: string; image: string; ports: { published: number; target: number }[] }[]
  >;
  /** 2.80.0: main sites whose generated file the user edited, so its web UIs stay published straight from Docker. */
  readonly editedGenerated: Set<string>;
  /**
   * What a fix task, copyEnvExample or prepareEnv put right, per site (§10.4): 'vendor', 'nodeModules', 'env' and
   * 'appKey'.
   */
  readonly fixed: Map<string, Set<string>>;
  /** The pending migrations the last Check migrations found, per site. */
  readonly migrations: Map<string, number>;
  pid: number;
}

const stores = new WeakMap<MockState, SitesStore>();

export const processId = (siteId: string, key: string): string => `${siteId}/${key}`;

/** The mock's sites store; the first use registers its clean-up with the mock's lifecycle. */
export function sitesOf(mock: MockState): SitesStore {
  let store = stores.get(mock);
  if (!store) {
    const created: SitesStore = {
      records: new Map(),
      runtime: new Map(),
      logs: new Map(),
      follows: new Map(),
      timers: new Map(),
      approvals: new Set(),
      services: new Map(),
      generated: new Map(),
      editedGenerated: new Set(),
      fixed: new Map(),
      migrations: new Map(),
      pid: 41_000,
    };
    store = created;
    stores.set(mock, created);
    // A window's follows end with it; its sites keep running (§5.3).
    mock.lifecycle.released.push((origin) => {
      for (const followers of created.follows.values()) followers.delete(origin.id);
    });
    mock.lifecycle.closed.push(() => {
      for (const timers of created.timers.values()) for (const timer of timers) clearTimeout(timer);
      created.timers.clear();
    });
  }
  return store;
}

export function sitesError(
  code: SuiteErrorCode,
  message: string,
  reason: SitesReason,
  hint?: string,
  data: object = {},
): Error {
  return suiteError(code, message, { data: { ...data, reason }, ...(hint === undefined ? {} : { hint }) });
}

export function siteRecord(mock: MockState, siteId: string): SiteRecord {
  const record = sitesOf(mock).records.get(siteId);
  if (!record) throw suiteError('NOT_FOUND', `Site ${siteId} not found`);
  return record;
}

/** The folder detection reads: a branch site runs its main site's project in its own worktree. */
export function folderOf(mock: MockState, record: SiteRecord): FakeSiteFolder | null {
  const main = record.branch && sitesOf(mock).records.get(record.branch.mainSiteId);
  return siteFolder(main ? main.rootPath : record.rootPath);
}

/** A folder the fake file system has: a sites fixture, a Project fixture or a temp folder. */
export const folderExists = (rootPath: string): boolean =>
  siteFolder(rootPath) !== null || fakeFolder(rootPath) !== undefined;

/** The lowest port from sites.basePort up that no site holds as a preferred port, nor `taken`. */
export function nextPreferredPort(mock: MockState, taken: ReadonlySet<number> = new Set()): number {
  const held = new Set(taken);
  for (const record of sitesOf(mock).records.values())
    for (const process of Object.values(record.processes))
      if (process.preferredPort !== null) held.add(process.preferredPort);
  let port = mock.settings['sites.basePort'];
  while (held.has(port)) port += 1;
  return port;
}

/** Hands out preferred ports for a port-taking process that has none yet, in detection order. */
export function portPicker(mock: MockState): () => number {
  const taken = new Set<number>();
  return () => {
    const port = nextPreferredPort(mock, taken);
    taken.add(port);
    return port;
  };
}

/** The main site of a Project: its first site that isn't a branch. */
export function mainSiteOf(mock: MockState, projectId: string): SiteRecord | null {
  return (
    [...sitesOf(mock).records.values()]
      // An image site (2.73.0) runs beside the main site, and is never it.
      .filter((record) => record.projectId === projectId && record.branch === null && !record.image)
      .sort((a, b) => a.name.localeCompare(b.name))[0] ?? null
  );
}

/** A branch site's main site, else the site itself: whose Project file holds the recipe (§10.1). */
export function mainOf(mock: MockState, record: SiteRecord): SiteRecord {
  return (record.branch && sitesOf(mock).records.get(record.branch.mainSiteId)) ?? record;
}

export interface RecipeRead {
  state: SiteRecipeSummary['state'];
  section: SitesProjectSection | null;
  error: { path: string; message: string } | null;
}

/** The `sites` section of the main site's Project file (§4.3); an invalid one names its first problem. */
export function recipeOf(mock: MockState, record: SiteRecord): RecipeRead {
  const main = mainOf(mock, record);
  const project = main.projectId === null ? undefined : mock.projectRecords.get(main.projectId);
  if (!project) return { state: 'noProject', section: null, error: null };
  const file = projectFileAt(mock, project.rootPath);
  const raw = file.state === 'ok' ? file.file['sites'] : undefined;
  if (raw === undefined) return { state: 'absent', section: null, error: null };
  const parsed = SitesProjectSectionSchema.safeParse(raw);
  if (parsed.success) return { state: 'ok', section: parsed.data, error: null };
  const issue = parsed.error.issues[0];
  return {
    state: 'invalid',
    section: null,
    error: { path: ['sites', ...(issue?.path ?? [])].join('.'), message: issue?.message ?? 'Not valid' },
  };
}

/**
 * The site's processes before its switches: detected, then the recipe's key by key (null removes one), then the
 * user's own (§10.1). Argv stays as written, with {php} and {pm} unfilled.
 */
export function templatesOf(mock: MockState, record: SiteRecord): SiteProcess[] {
  const layered = new Map(
    detectedProcesses(folderOf(mock, record), '{php}', () => 0).map((process) => [process.key, process]),
  );
  const own = (key: string, run: string[], port: boolean, enabled: boolean, origin: SiteProcess['origin']) =>
    layered.set(key, {
      key,
      argv: run,
      enabled,
      preferredPort: port ? 0 : null,
      origin,
      readiness: port ? 'port' : 'spawned',
    });
  for (const [key, entry] of Object.entries(recipeOf(mock, record).section?.processes ?? {}))
    if (entry === null) layered.delete(key);
    else own(key, entry.run, entry.port === true, entry.start !== 'manual', 'project');
  for (const [key, saved] of Object.entries(record.processes))
    if (saved.run) own(key, saved.run, saved.port === true, true, 'personal');
  return [...layered.values()];
}

/** The command lines main's box shows for a site's recipe and personal processes (§10.1). */
export function recipeLines(mock: MockState, record: SiteRecord): string[] {
  return templatesOf(mock, record)
    .filter((process) => process.origin !== 'detected')
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((process) => `${process.key}: ${process.argv.join(' ')}`);
}

/** What main's box approves: the main site's exact command list (a branch site shares its main site's). */
export const recipeKey = (mock: MockState, record: SiteRecord): string =>
  [mainOf(mock, record).id, ...recipeLines(mock, record)].join('\n');

export function recipeSummary(mock: MockState, record: SiteRecord): SiteRecipeSummary {
  const lines = recipeLines(mock, record);
  const approval =
    lines.length === 0
      ? 'notNeeded'
      : sitesOf(mock).approvals.has(recipeKey(mock, record))
        ? 'approved'
        : 'needed';
  return { state: recipeOf(mock, record).state, approval };
}

/** The site's processes, {php} and {pm} filled, with the record's switches and ports. */
export function processesOf(mock: MockState, record: SiteRecord): SiteProcess[] {
  const folder = folderOf(mock, record);
  const { runtime } = pickPhp(phpRuntimes(mock), record.phpSetting, folder?.phpConstraint ?? null);
  const fill = { '{php}': runtime?.binary ?? 'php', '{pm}': folder?.packageManager ?? 'npm' } as Record<
    string,
    string
  >;
  return templatesOf(mock, record).map((process) => {
    const saved = record.processes[process.key];
    return {
      ...process,
      argv: process.argv.map((token) => fill[token] ?? token),
      enabled: saved?.enabled ?? process.enabled,
      preferredPort: process.preferredPort === null ? null : (saved?.preferredPort ?? null),
    };
  });
}

/** Where a process's log lives: under the data folder, for Reveal. */
export const logPathOf = (siteId: string, key: string): string =>
  `/mock/${brand.dataFolder}/sites/${siteId}/logs/${key}.log`;

export function stoppedProcess(siteId: string, key: string): SiteProcessRuntime {
  return {
    state: 'stopped',
    pid: null,
    port: null,
    since: null,
    restarts: 0,
    exitCode: null,
    problem: null,
    logPath: logPathOf(siteId, key),
  };
}

export function processRuntime(mock: MockState, siteId: string, key: string): SiteProcessRuntime {
  const store = sitesOf(mock);
  let processes = store.runtime.get(siteId);
  if (!processes) {
    processes = new Map();
    store.runtime.set(siteId, processes);
  }
  let runtime = processes.get(key);
  if (!runtime) {
    runtime = stoppedProcess(siteId, key);
    processes.set(key, runtime);
  }
  return runtime;
}

/** The enabled processes' common state, or `partial`; a disabled process counts while it runs. */
function siteState(processes: SiteProcess[], runtime: Record<string, SiteProcessRuntime>): SiteState {
  const states = new Set(
    processes
      .filter((process) => process.enabled || runtime[process.key]?.state !== 'stopped')
      .map((process) => runtime[process.key]?.state ?? 'stopped'),
  );
  if (states.size === 0) return 'stopped';
  if (states.size === 1) return [...states][0] ?? 'stopped';
  return 'partial';
}

/** A fix task's process key (§10.4): it runs once, beside the site's processes, and never counts in its state. */
export const isTask = (key: string): boolean => key.startsWith(TASK_PROCESS_PREFIX);

export function runtimeOf(mock: MockState, record: SiteRecord): SiteRuntime {
  const processes = processesOf(mock, record);
  const runtime = Object.fromEntries(
    processes.map((process) => [process.key, { ...processRuntime(mock, record.id, process.key) }]),
  );
  const state = siteState(processes, runtime);
  for (const [key, task] of sitesOf(mock).runtime.get(record.id) ?? [])
    if (isTask(key)) runtime[key] = { ...task };
  return { state, processes: runtime };
}

/** The router's name for a site (§7.2): <slug>.localhost, a branch's <branch>.<main slug>.localhost. */
function routerHost(mock: MockState, record: SiteRecord): string {
  return record.branch ? `${record.branch.slug}.${mainOf(mock, record).slug}` : record.slug;
}

const URL_PROCESSES = ['web', 'dev'];

/**
 * The URL a running site opens at: the router's `*.localhost` name (§7.2), its `.test` name once that system change is
 * on, over HTTPS once the local CA is trusted (Phase 3 plan §3.2). The mock's router always listens.
 */
function routedUrl(mock: MockState, record: SiteRecord): string {
  const system = phase3Of(mock).system;
  const host = `${routerHost(mock, record)}.${system.has('testNames') ? 'test' : 'localhost'}`;
  const https = system.has('caTrust');
  const port = https ? mock.settings['sites.httpsPort'] : mock.settings['sites.routerPort'];
  const shown = port === (https ? 443 : 80) ? '' : `:${port}`;
  return `${https ? 'https' : 'http'}://${host}${shown}`;
}

/** The port an image site's container answers on, in the mock. */
const IMAGE_PORT = 47_100;

/** A site as sites.get returns it. */
export function siteView(mock: MockState, record: SiteRecord): Site {
  const folder = folderOf(mock, record);
  const php = pickPhp(phpRuntimes(mock), record.phpSetting, folder?.phpConstraint ?? null);
  // An image site runs its container, never the folder's processes, and only while it runs (the review of #880).
  const image = record.image ?? null;
  const runtime: Site['runtime'] = image
    ? { state: record.imageRunning === true ? 'running' : 'stopped', processes: {} }
    : runtimeOf(mock, record);
  const served = image
    ? record.imageRunning === true
      ? { port: IMAGE_PORT }
      : undefined
    : URL_PROCESSES.map((key) => runtime.processes[key]).find(
        (process) => process?.state === 'running' && process.port !== null,
      );
  const usesNode = folder !== null && (folder.kind === 'node' || folder.packageManager !== null);
  const node = nodeRuntimes()[0] ?? null;
  return {
    id: record.id,
    name: record.name,
    slug: record.slug,
    rootPath: record.rootPath,
    projectId: record.projectId,
    environmentKey: record.environmentKey,
    kind: folder?.kind ?? 'unknown',
    docroot: folder?.docroot ?? null,
    php: { setting: record.phpSetting, runtime: php.runtime, problem: php.problem },
    node: usesNode ? { runtime: node, problem: node ? null : 'nodeNotFound' } : null,
    processes: image ? [] : processesOf(mock, record),
    branch: record.branch ? structuredClone(record.branch) : null,
    url: served ? routedUrl(mock, record) : null,
    directUrl: served ? `http://127.0.0.1:${served.port}` : null,
    missing: record.branch === null && !image && !folderExists(record.rootPath),
    runtime,
    recipe: recipeSummary(mock, record),
    share: phase3Of(mock).shares.get(record.id) ?? null,
    image: record.image ? structuredClone(record.image) : null,
  };
}

/** Sends a site's runtime to every window (sites.state). */
export function broadcastState(mock: MockState, siteId: string): void {
  const record = sitesOf(mock).records.get(siteId);
  if (record) mock.events.broadcast('sites.state', { siteId, runtime: runtimeOf(mock, record) });
}

export function broadcastChanged(
  mock: MockState,
  siteId: string,
  reason: 'created' | 'updated' | 'removed',
): void {
  mock.persist(SITES_SLICE);
  mock.events.broadcast('sites.changed', { siteId, reason });
}

/** The environments a site may attach to: never one a laptop shouldn't call its own (§4.5). */
export const LOCAL_TAGS: ReadonlySet<ProjectEnvironment['tag']> = new Set([
  'local',
  'development',
  'testing',
]);

/** `name` as a slug: lowercase letters, digits and inner hyphens, at most 40 characters. */
export function slugOf(name: string, fallback = 'site'): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36)
      .replace(/-+$/, '') || fallback
  );
}

/** A unique slug for `name`; a taken one gets -2, -3, … */
export function uniqueSlug(mock: MockState, name: string, except?: string): string {
  const base = slugOf(name);
  const taken = new Set(
    [...sitesOf(mock).records.values()].filter((r) => r.id !== except).map((r) => r.slug),
  );
  let slug = base;
  for (let n = 2; taken.has(slug); n += 1) slug = `${base}-${n}`;
  return slug;
}

/** Whose rungs a site's risky action asks: its Project environment's, else those of tag local. */
export function approvalContextOf(site: {
  projectId: string | null;
  environmentKey: string | null;
  name: string;
}): ApprovalContext {
  return site.projectId !== null && site.environmentKey !== null
    ? { projectId: site.projectId, environmentKey: site.environmentKey }
    : { tag: 'local', name: site.name };
}
