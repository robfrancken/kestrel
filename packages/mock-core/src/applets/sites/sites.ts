import {
  suiteError,
  type ParamsOf,
  type ProjectLinkRef,
  type Site,
  type SiteCheck,
  type SiteCheckAction,
  type CORE_METHODS,
  toolData,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { folderName, projectRecord, removeLinks, sameLink } from '#mock-core/runtime/projects';
import { requireApproval } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { phpRuntimes, pickPhp, satisfies } from './detect';
import { TASK_LINES } from './fixtures';
import { installableFor, installManaged } from './managed';
import { playTask, stopAll } from './supervise';
import {
  approvalContextOf,
  broadcastChanged,
  folderExists,
  folderOf,
  LOCAL_TAGS,
  portPicker,
  siteRecord,
  sitesError,
  sitesOf,
  siteView,
  templatesOf,
  uniqueSlug,
  type SiteRecord,
} from './store';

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
    throw sitesError('TOOL_NOT_FOUND', `No PHP at ${setting}`, 'phpNotFound', undefined, toolData('php'));
}

function applyPatches(
  mock: MockState,
  record: SiteRecord,
  patches: CreateParams['processes'] | undefined,
): void {
  if (!patches) return;
  for (const [key, patch] of Object.entries(patches)) {
    // A personal process (§10.1): `run` sets the user's own command for the key, `run: null` drops it again.
    if (patch.run === null) {
      const saved = record.processes[key];
      if (saved?.run) {
        delete saved.run;
        delete saved.port;
      }
    } else if (patch.run !== undefined) {
      record.processes[key] = {
        ...(record.processes[key] ?? { enabled: true, preferredPort: null }),
        run: patch.run,
        port: patch.port ?? record.processes[key]?.port ?? false,
      };
      const personal = Object.values(record.processes).filter((saved) => saved.run).length;
      if (personal > MAX_PERSONAL)
        throw suiteError('INVALID_INPUT', `A site has at most ${MAX_PERSONAL} processes of your own`);
    } else if (patch.port !== undefined) {
      const saved = record.processes[key];
      if (!saved?.run)
        throw suiteError('INVALID_INPUT', 'Only a process of your own says whether it takes a port');
      saved.port = patch.port;
    }
    if (!templatesOf(mock, record).some((process) => process.key === key)) {
      if (patch.run !== null) throw suiteError('NOT_FOUND', `Site ${record.name} has no process ${key}`);
      delete record.processes[key];
      continue;
    }
    assignPorts(mock, record);
    const saved = record.processes[key];
    if (!saved) throw suiteError('NOT_FOUND', `Site ${record.name} has no process ${key}`);
    if (patch.enabled !== undefined) saved.enabled = patch.enabled;
    if (patch.preferredPort !== undefined && saved.preferredPort !== null)
      saved.preferredPort = patch.preferredPort;
  }
}

/** Personal processes per site, as the core caps them (local sites design §10.1). */
const MAX_PERSONAL = 16;

/** sites.create: the record, its preferred ports, and its sites/site link when it has a Project. */
export function createSite(mock: MockState, params: CreateParams): Site {
  const store = sitesOf(mock);
  const rootPath = params.rootPath.replace(/[\\/]+$/, '');
  if (!folderExists(rootPath))
    throw sitesError('IO_ERROR', `There is no folder at ${rootPath}`, 'folderMissing');
  const taken = [...store.records.values()].find((r) => r.branch === null && r.rootPath === rootPath);
  if (taken)
    throw suiteError('INVALID_INPUT', `${taken.name} serves ${rootPath} already`, {
      hint: `Open ${taken.name} in the sidebar: a folder has one site.`,
    });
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

/** Gives each process its switch and, if it takes a port, its preferred port (§5.1): detected, recipe and personal. */
export function assignPorts(mock: MockState, record: SiteRecord): void {
  const next = portPicker(mock);
  for (const process of templatesOf(mock, record)) {
    const saved = record.processes[process.key];
    if (!saved) {
      record.processes[process.key] = {
        enabled: process.enabled,
        preferredPort: process.preferredPort === null ? null : next(),
      };
    } else if (process.preferredPort !== null && saved.preferredPort === null) saved.preferredPort = next();
  }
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

/** The health ladder (§10.4): SITES-6's checks and the Phase 2 rungs, in SITE_CHECK_IDS order. */
export function checks(mock: MockState, siteId: string, migrations = false): SiteCheck[] {
  const store = sitesOf(mock);
  const record = siteRecord(mock, siteId);
  const site = siteView(mock, record);
  const folder = folderOf(mock, record);
  const fixed = store.fixed.get(siteId) ?? new Set<string>();
  const row = (
    id: SiteCheck['id'],
    state: SiteCheck['state'],
    problem: SiteCheck['problem'] = null,
    values: SiteCheck['values'] = {},
    process: string | null = null,
    action: SiteCheckAction | null = null,
  ): SiteCheck => ({ id, process, state, problem, values, action });
  const usesPhp = site.kind === 'laravel' || site.kind === 'php';
  const laravel = site.kind === 'laravel';
  const php = pickPhp(phpRuntimes(mock), record.phpSetting, folder?.phpConstraint ?? null);
  const constraint = folder?.phpConstraint ?? '';
  const vendor = (folder?.vendor ?? false) || fixed.has('vendor');
  const nodeModules = (folder?.nodeModules ?? false) || fixed.has('nodeModules');
  const env = fixed.has('env') ? 'present' : (folder?.env ?? 'missing');
  if (migrations && laravel) store.migrations.set(siteId, folder?.pendingMigrations ?? 0);
  const pending = store.migrations.get(siteId);
  const routerOn = [...store.records.values()].some((other) => siteView(mock, other).url !== null);
  // Phase 3 (plan §3.1): a PHP the manifest has, when none here serves the site, is the rung's one action.
  const install =
    usesPhp && (php.runtime === null || !satisfies(php.runtime.version, folder?.phpConstraint ?? null))
      ? installableFor(mock, 'php', (version) => satisfies(version, folder?.phpConstraint ?? null))
      : null;
  const installValues: Record<string, string> = install ? { kind: 'php', install: install.version } : {};
  const installAction = install ? 'installPhp' : null;
  const rows: SiteCheck[] = [
    site.missing
      ? row('folder', 'problem', 'folderMissing')
      : row('folder', 'ok', null, { path: site.rootPath }),
    row('windowsPath', 'skipped'),
    !usesPhp
      ? row('php', 'skipped')
      : php.runtime === null
        ? row(
            'php',
            'problem',
            php.problem ?? 'phpNotFound',
            { constraint, ...installValues },
            null,
            installAction,
          )
        : row(
            'php',
            php.problem === null && satisfies(php.runtime.version, folder?.phpConstraint ?? null)
              ? 'ok'
              : 'warning',
            php.problem,
            { version: php.runtime.version, constraint, ...installValues },
            null,
            installAction,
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
      ? row('vendor', vendor ? 'ok' : 'skipped')
      : vendor
        ? row('vendor', 'ok')
        : row('vendor', 'problem', 'vendorMissing', {}, null, 'composerInstall'),
    site.node === null
      ? row('nodeModules', 'skipped')
      : nodeModules
        ? row('nodeModules', 'ok')
        : row('nodeModules', 'problem', 'nodeModulesMissing', {}, null, 'packagesInstall'),
    env === 'present'
      ? row('env', 'ok')
      : laravel
        ? row(
            'env',
            'problem',
            'envMissing',
            { example: env === 'exampleOnly' ? 1 : 0 },
            null,
            env === 'exampleOnly' ? 'prepareEnv' : null,
          )
        : row('env', 'skipped'),
    !laravel || env !== 'present'
      ? row('appKey', 'skipped')
      : folder?.appKey || fixed.has('appKey')
        ? row('appKey', 'ok')
        : row('appKey', 'problem', 'appKeyMissing'),
    folder?.appUrl && site.url && folder.appUrl !== site.url
      ? row('appUrl', 'warning', null, { appUrl: folder.appUrl, url: site.url })
      : row('appUrl', folder?.appUrl ? 'ok' : 'skipped'),
    // Phase 3 (plan §3.4): behind HTTPS or a share, the mock's Laravel sites don't trust the proxy yet.
    laravel && (site.share !== null || site.url?.startsWith('https:') === true)
      ? row('trustProxies', 'warning', 'proxiesNotTrusted', { snippet: "->trustProxies(at: '127.0.0.1')" })
      : row('trustProxies', 'skipped'),
  ];
  for (const process of site.processes)
    if (process.preferredPort !== null) {
      const port = site.runtime.processes[process.key]?.port ?? process.preferredPort;
      rows.push(row('port', 'ok', null, { port }, process.key));
    }
  const notRunning = site.processes
    .filter((process) => process.enabled && site.runtime.processes[process.key]?.state !== 'running')
    .map((process) => process.key);
  rows.push(
    routerOn
      ? row('router', 'ok', null, { port: mock.settings['sites.routerPort'] })
      : row('router', 'skipped'),
    // Chrome, Edge and Firefox resolve *.localhost themselves; the mock's system resolver does too.
    routerOn ? row('localhostNames', 'ok') : row('localhostNames', 'skipped'),
    folder?.database?.host && folder.database.port !== null
      ? row(
          'database',
          // Probes loopback only: a remote host is never reached from the checks.
          folder.database.loopback ? 'ok' : 'skipped',
          null,
          { host: folder.database.host, port: folder.database.port, driver: folder.database.driver },
        )
      : row('database', 'skipped'),
    !laravel || pending === undefined
      ? row('migrations', 'skipped')
      : pending > 0
        ? row('migrations', 'warning', 'migrationsPending', { pending })
        : row('migrations', 'ok', null, { pending: 0 }),
    site.runtime.state === 'stopped'
      ? row('processes', 'skipped')
      : notRunning.length > 0
        ? row('processes', 'warning', 'notRunning', { keys: notRunning.join(', ') })
        : row('processes', 'ok'),
  );
  return rows;
}

/**
 * sites.fixCheck (§10.4): composer install or the package manager as a task, or `.env` from `.env.example`. Phase 3:
 * a managed PHP or Node install for the rung (its installId comes back), and prepareEnv, which copies `.env.example`
 * and generates the key only on the `.env` it just created.
 */
export async function fixCheck(
  mock: MockState,
  siteId: string,
  action: SiteCheckAction,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<{ process: string | null; installId?: string }> {
  const record = siteRecord(mock, siteId);
  const site = siteView(mock, record);
  const folder = folderOf(mock, record);
  const fixed = sitesOf(mock).fixed.get(siteId) ?? new Set<string>();
  sitesOf(mock).fixed.set(siteId, fixed);
  if (action === 'installPhp' || action === 'installNode') {
    const kind = action === 'installPhp' ? 'php' : 'node';
    const constraint = (kind === 'php' ? folder?.phpConstraint : folder?.nodeConstraint) ?? null;
    const entry = installableFor(mock, kind, (version) => satisfies(version, constraint));
    if (!entry)
      throw sitesError(
        'INVALID_INPUT',
        `No ${kind} build here satisfies ${constraint ?? 'this site'}`,
        'notAvailableHere',
      );
    return { process: null, ...installManaged(mock, kind, entry.version) };
  }
  if (action === 'prepareEnv') {
    const env = fixed.has('env') ? 'present' : (folder?.env ?? 'missing');
    if (site.kind !== 'laravel' || env !== 'exampleOnly')
      throw suiteError('INVALID_INPUT', `${site.name} needs a .env.example and no .env to prepare one`);
    await requireApproval(
      mock,
      {
        applet: 'sites',
        riskClass: 'execute',
        target: site.name,
        context: approvalContextOf(record),
        summary: `Copy .env.example to .env in ${site.name} and generate its key`,
      },
      origin,
      signal,
    );
    fixed.add('env');
    fixed.add('appKey');
    playTask(mock, record, 'task-env', TASK_LINES['task-env'] ?? [], () =>
      broadcastChanged(mock, siteId, 'updated'),
    );
    return { process: 'task-env' };
  }
  if (action === 'copyEnvExample') {
    const env = fixed.has('env') ? 'present' : (folder?.env ?? 'missing');
    if (env === 'present')
      throw suiteError('INVALID_INPUT', `${site.name} has a .env already: nothing is overwritten`);
    if (env === 'missing') throw suiteError('INVALID_INPUT', `${site.name} has no .env.example to copy`);
    fixed.add('env');
    broadcastChanged(mock, siteId, 'updated');
    return { process: null };
  }
  if (action === 'composerInstall' && site.kind !== 'laravel' && site.kind !== 'php')
    throw suiteError('INVALID_INPUT', `${site.name} has no composer.json`);
  if (action === 'packagesInstall' && site.node === null)
    throw suiteError('INVALID_INPUT', `${site.name} has no package.json`);
  await requireApproval(
    mock,
    {
      applet: 'sites',
      riskClass: 'execute',
      target: site.name,
      context: approvalContextOf(record),
      summary:
        action === 'composerInstall' ? `composer install in ${site.name}` : `Install ${site.name}’s packages`,
    },
    origin,
    signal,
  );
  const key = action === 'composerInstall' ? 'task-vendor' : 'task-packages';
  playTask(mock, record, key, TASK_LINES[key] ?? [], () =>
    fixed.add(action === 'composerInstall' ? 'vendor' : 'nodeModules'),
  );
  return { process: key };
}
