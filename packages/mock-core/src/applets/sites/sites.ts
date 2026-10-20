import {
  suiteError,
  type ParamsOf,
  type ProjectLinkRef,
  type Site,
  type SiteCheck,
  type CORE_METHODS,
} from '@suite/contracts';

import { folderName, projectRecord, removeLinks, sameLink } from '#mock-core/runtime/projects';
import type { MockState } from '#mock-core/runtime/state';
import { phpRuntimes, pickPhp, satisfies } from './detect';
import { stopAll } from './supervise';
import {
  broadcastChanged,
  folderExists,
  folderOf,
  LOCAL_TAGS,
  portPicker,
  processesOf,
  siteRecord,
  sitesError,
  sitesOf,
  siteView,
  uniqueSlug,
  type SiteRecord,
} from './store';
import { detectedProcesses } from './detect';

// Site records in the mock (local sites design §4.2, §4.5): create, update and remove with their sites/site link,
// the list "This project" first, and SITES-6's checks.

type Methods = typeof CORE_METHODS;
type CreateParams = ParamsOf<Methods, 'sites.create'>;
type PatchParams = ParamsOf<Methods, 'sites.update'>['patch'];

const linkOf = (record: SiteRecord): ProjectLinkRef | null =>
  record.projectId === null || record.environmentKey === null || record.branch !== null
    ? null
    : {
        projectId: record.projectId,
        environmentKey: record.environmentKey,
        applet: 'sites',
        kind: 'site',
        targetId: record.id,
      };

/** Makes the site's sites/site link match its record (null: the site is gone). */
function syncLink(mock: MockState, siteId: string, record: SiteRecord | null): void {
  const mine = (link: ProjectLinkRef): boolean =>
    link.applet === 'sites' && link.kind === 'site' && link.targetId === siteId;
  const wanted = record ? linkOf(record) : null;
  if (wanted && mock.projectLinks.some((link) => sameLink(link, wanted))) return;
  removeLinks(mock, mine);
  if (!wanted) return;
  mock.projectLinks.push(wanted);
  mock.persist('projects');
  mock.events.broadcast('projects.changed', { projectId: wanted.projectId, reason: 'links' });
}

/** The environment a Project's site attaches to: the one named, else the first tagged local. */
function environmentFor(mock: MockState, projectId: string, environmentKey: string | undefined): string {
  const { environments } = projectRecord(mock, projectId);
  const environment =
    environmentKey === undefined
      ? environments.find((env) => env.tag === 'local')
      : environments.find((env) => env.key === environmentKey);
  if (environmentKey !== undefined && !environment)
    throw suiteError('NOT_FOUND', `Environment ${environmentKey} not found`);
  if (!environment || !LOCAL_TAGS.has(environment.tag))
    throw sitesError(
      'INVALID_INPUT',
      'A site attaches only to an environment tagged local, development or testing',
      'notLocalEnvironment',
    );
  return environment.key;
}

function checkPhpSetting(mock: MockState, setting: string): void {
  if (setting !== '' && !phpRuntimes(mock).some((runtime) => runtime.binary === setting))
    throw sitesError('TOOL_NOT_FOUND', `No PHP at ${setting}`, 'phpNotFound');
}

function applyPatches(
  mock: MockState,
  record: SiteRecord,
  patches: CreateParams['processes'] | undefined,
): void {
  if (!patches) return;
  const keys = new Set(processesOf(mock, record).map((process) => process.key));
  for (const [key, patch] of Object.entries(patches)) {
    const saved = record.processes[key];
    if (!keys.has(key) || !saved) throw suiteError('NOT_FOUND', `Site ${record.name} has no process ${key}`);
    if (patch.enabled !== undefined) saved.enabled = patch.enabled;
    if (patch.preferredPort !== undefined && saved.preferredPort !== null)
      saved.preferredPort = patch.preferredPort;
  }
}

/** sites.create: the record, its preferred ports, and its sites/site link when it has a Project. */
export function createSite(mock: MockState, params: CreateParams): Site {
  const store = sitesOf(mock);
  const rootPath = params.rootPath.replace(/[\\/]+$/, '');
  if (!folderExists(rootPath))
    throw sitesError('IO_ERROR', `There is no folder at ${rootPath}`, 'folderMissing');
  if ([...store.records.values()].some((r) => r.branch === null && r.rootPath === rootPath))
    throw suiteError('INVALID_INPUT', `A site already serves ${rootPath}`);
  const projectId = params.projectId ?? null;
  const environmentKey = projectId === null ? null : environmentFor(mock, projectId, params.environmentKey);
  const phpSetting = params.phpSetting ?? '';
  checkPhpSetting(mock, phpSetting);
  const name = params.name ?? folderName(rootPath);
  const record: SiteRecord = {
    id: mock.id(),
    name,
    slug: uniqueSlug(mock, name),
    rootPath,
    projectId,
    environmentKey,
    phpSetting,
    processes: {},
    branch: null,
  };
  assignPorts(mock, record);
  applyPatches(mock, record, params.processes);
  store.records.set(record.id, record);
  syncLink(mock, record.id, record);
  broadcastChanged(mock, record.id, 'created');
  return siteView(mock, record);
}

/** Gives each detected process its switch and, if it takes a port, its preferred port (§5.1). */
export function assignPorts(mock: MockState, record: SiteRecord): void {
  const next = portPicker(mock);
  const folder = folderOf(mock, record);
  for (const process of detectedProcesses(folder, 'php', () => 0))
    record.processes[process.key] ??= {
      enabled: process.enabled,
      preferredPort: process.preferredPort === null ? null : next(),
    };
}

export function updateSite(mock: MockState, siteId: string, patch: PatchParams): Site {
  const record = siteRecord(mock, siteId);
  const next: SiteRecord = structuredClone(record);
  if (patch.name !== undefined) {
    next.name = patch.name;
    next.slug = uniqueSlug(mock, patch.name, record.id);
  }
  if (patch.environmentKey !== undefined) {
    if (next.projectId === null)
      throw suiteError('INVALID_INPUT', 'Only a site of a Project has an environment');
    next.environmentKey = environmentFor(mock, next.projectId, patch.environmentKey);
  }
  if (patch.phpSetting !== undefined) {
    checkPhpSetting(mock, patch.phpSetting);
    next.phpSetting = patch.phpSetting;
  }
  applyPatches(mock, next, patch.processes);
  sitesOf(mock).records.set(siteId, next);
  syncLink(mock, siteId, next);
  broadcastChanged(mock, siteId, 'updated');
  return siteView(mock, next);
}

/** sites.remove: stops the site and forgets it; touches no file. A branch site goes through its plan. */
export function removeSite(mock: MockState, siteId: string): void {
  const record = siteRecord(mock, siteId);
  if (record.branch !== null)
    throw suiteError('INVALID_INPUT', `${record.name} is a branch site: remove it with its plan`);
  forgetSite(mock, siteId);
}

/** Stops a site, drops its record, its logs and its link. */
export function forgetSite(mock: MockState, siteId: string): void {
  const store = sitesOf(mock);
  stopAll(mock, siteId);
  store.records.delete(siteId);
  for (const id of [...store.logs.keys()]) if (id.startsWith(`${siteId}/`)) store.logs.delete(id);
  for (const id of [...store.follows.keys()]) if (id.startsWith(`${siteId}/`)) store.follows.delete(id);
  syncLink(mock, siteId, null);
  broadcastChanged(mock, siteId, 'removed');
}

const byName = (a: SiteRecord, b: SiteRecord): number =>
  a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/** sites.list: that Project's sites first, then the rest; each main site followed by its branch sites. */
export function listSites(mock: MockState, projectId: string | undefined): Site[] {
  if (projectId !== undefined) projectRecord(mock, projectId);
  const records = [...sitesOf(mock).records.values()];
  const mains = records.filter((r) => r.branch === null).sort(byName);
  const branchesOf = (mainId: string): SiteRecord[] =>
    records.filter((r) => r.branch?.mainSiteId === mainId).sort(byName);
  const orphans = records.filter(
    (r) => r.branch !== null && !mains.some((m) => m.id === r.branch?.mainSiteId),
  );
  const ordered = [
    ...mains.filter((r) => r.projectId === projectId),
    ...mains.filter((r) => projectId === undefined || r.projectId !== projectId),
  ].flatMap((main) => [main, ...branchesOf(main.id)]);
  return [...ordered, ...orphans.sort(byName)].map((record) => siteView(mock, record));
}

/** SITES-6's checks, in SITE_CHECK_IDS order (§2 of the plan). */
export function checks(mock: MockState, siteId: string): SiteCheck[] {
  const record = siteRecord(mock, siteId);
  const site = siteView(mock, record);
  const folder = folderOf(mock, record);
  const row = (
    id: SiteCheck['id'],
    state: SiteCheck['state'],
    problem: SiteCheck['problem'] = null,
    values: SiteCheck['values'] = {},
    process: string | null = null,
  ): SiteCheck => ({ id, process, state, problem, values });
  const usesPhp = site.kind === 'laravel' || site.kind === 'php';
  const php = pickPhp(phpRuntimes(mock), record.phpSetting, folder?.phpConstraint ?? null);
  const constraint = folder?.phpConstraint ?? '';
  const rows: SiteCheck[] = [
    site.missing
      ? row('folder', 'problem', 'folderMissing')
      : row('folder', 'ok', null, { path: site.rootPath }),
    !usesPhp
      ? row('php', 'skipped')
      : php.runtime === null
        ? row('php', 'problem', php.problem ?? 'phpNotFound')
        : row(
            'php',
            php.problem === null && satisfies(php.runtime.version, folder?.phpConstraint ?? null)
              ? 'ok'
              : 'warning',
            php.problem,
            { version: php.runtime.version, constraint },
          ),
    site.node === null
      ? row('node', 'skipped')
      : site.node.runtime === null
        ? row('node', 'problem', 'nodeNotFound')
        : row('node', 'ok', null, {
            version: site.node.runtime.version,
            constraint: folder?.nodeConstraint ?? '',
          }),
    !usesPhp || site.kind === 'php'
      ? row('vendor', folder?.vendor ? 'ok' : 'skipped')
      : row('vendor', folder?.vendor ? 'ok' : 'problem', folder?.vendor ? null : 'vendorMissing'),
    site.node === null
      ? row('nodeModules', 'skipped')
      : row(
          'nodeModules',
          folder?.nodeModules ? 'ok' : 'problem',
          folder?.nodeModules ? null : 'nodeModulesMissing',
        ),
    folder?.env === 'present'
      ? row('env', 'ok')
      : row(
          'env',
          site.kind === 'laravel' ? 'problem' : 'skipped',
          site.kind === 'laravel' ? 'envMissing' : null,
        ),
    folder?.appUrl && site.url && folder.appUrl !== site.url
      ? row('appUrl', 'warning', null, { appUrl: folder.appUrl, url: site.url })
      : row('appUrl', folder?.appUrl ? 'ok' : 'skipped'),
    folder?.database?.host && folder.database.port !== null
      ? row(
          'database',
          // Probes loopback only: a remote host is never reached from the checks.
          folder.database.loopback ? 'ok' : 'skipped',
          null,
          { host: folder.database.host, port: folder.database.port, driver: folder.database.driver },
        )
      : row('database', 'skipped'),
  ];
  for (const process of site.processes)
    if (process.preferredPort !== null) {
      const port = site.runtime.processes[process.key]?.port ?? process.preferredPort;
      rows.push(row('port', 'ok', null, { port }, process.key));
    }
  return rows;
}
