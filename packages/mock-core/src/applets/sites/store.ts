import { brand } from '@suite/brand';
import {
  suiteError,
  type ApprovalContext,
  type ProjectEnvironment,
  type Site,
  type SiteBranch,
  type SiteLogLine,
  type SiteProcess,
  type SiteProcessRuntime,
  type SiteRuntime,
  type SitesReason,
  type SiteState,
  type SuiteErrorCode,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { fakeFolder } from '#mock-core/runtime/projects';
import type { MockState } from '#mock-core/runtime/state';
import { detectedProcesses, phpRuntimes, pickPhp, siteFolder, nodeRuntimes } from './detect';
import type { FakeSiteFolder } from './fixtures';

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
  /** Per detected process: the user's switch and the preferred port handed out at creation. */
  processes: Record<string, { enabled: boolean; preferredPort: number | null }>;
  branch: SiteBranch | null;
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

export function sitesError(code: SuiteErrorCode, message: string, reason: SitesReason, hint?: string): Error {
  return suiteError(code, message, { data: { reason }, ...(hint === undefined ? {} : { hint }) });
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

/** The site's processes as detection builds them, with the record's switches and ports. */
export function processesOf(mock: MockState, record: SiteRecord): SiteProcess[] {
  const folder = folderOf(mock, record);
  const { runtime } = pickPhp(phpRuntimes(mock), record.phpSetting, folder?.phpConstraint ?? null);
  return detectedProcesses(folder, runtime?.binary ?? 'php', () => 0).map((process) => {
    const saved = record.processes[process.key];
    return {
      ...process,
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

export function runtimeOf(mock: MockState, record: SiteRecord): SiteRuntime {
  const processes = processesOf(mock, record);
  const runtime = Object.fromEntries(
    processes.map((process) => [process.key, { ...processRuntime(mock, record.id, process.key) }]),
  );
  return { state: siteState(processes, runtime), processes: runtime };
}

const URL_PROCESSES = ['web', 'dev'];

/** A site as sites.get returns it. */
export function siteView(mock: MockState, record: SiteRecord): Site {
  const folder = folderOf(mock, record);
  const php = pickPhp(phpRuntimes(mock), record.phpSetting, folder?.phpConstraint ?? null);
  const runtime = runtimeOf(mock, record);
  const served = URL_PROCESSES.map((key) => runtime.processes[key]).find(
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
    processes: processesOf(mock, record),
    branch: record.branch ? structuredClone(record.branch) : null,
    url: served ? `http://127.0.0.1:${served.port}` : null,
    missing: record.branch === null && !folderExists(record.rootPath),
    runtime,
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
