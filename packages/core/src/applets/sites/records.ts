import path from 'node:path';

import {
  suiteError,
  type ApprovalContext,
  type ProjectEnvironment,
  type ProjectLinkRef,
  type SiteProcess,
} from '@suite/contracts';

import type { SiteProcessSetting, SiteRecord } from '#core/store/types';
import type { ProcessTemplate } from './detect';
import { preferredPorts } from './ports';
import { sitesError } from './view';

// Local sites design §4.4 and §4.5: the rules for a site's record, as pure functions over the records and what
// detection found: its slug, its processes' switches and preferred ports, and the environment it attaches to.

export type ProcessPatches = Readonly<
  Record<
    string,
    {
      enabled?: boolean | undefined;
      preferredPort?: number | undefined;
      run?: string[] | null | undefined;
      port?: boolean | undefined;
    }
  >
>;

/** Processes of the user's own per site (§10.1), as the recipe caps its own. */
export const MAX_PERSONAL_PROCESSES = 16;

/** The environments a site may attach to: never one a laptop shouldn't call its own (§4.5). */
const LOCAL_TAGS: ReadonlySet<ProjectEnvironment['tag']> = new Set(['local', 'development', 'testing']);

/** `name` as a DNS label: lowercase letters, digits and inner hyphens, short enough for a `-NN` suffix. */
export function slugOf(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36)
    .replace(/-+$/, '');
  return slug === '' ? 'site' : slug;
}

/** `name`'s slug, with -2, -3, … when another site has it. */
export function uniqueSlug(name: string, records: readonly SiteRecord[], except?: string): string {
  const base = slugOf(name);
  const taken = new Set(records.filter((record) => record.id !== except).map((record) => record.slug));
  let slug = base;
  for (let n = 2; taken.has(slug); n += 1) slug = `${base}-${n}`;
  return slug;
}

/** Every site's preferred ports. */
export const heldPorts = (records: readonly SiteRecord[]): Set<number> =>
  new Set(
    records
      .flatMap((record) => Object.values(record.processes).map((process) => process.preferredPort))
      .filter((port): port is number => port !== null),
  );

/**
 * Per detected process: its switch (as detected unless saved), and a preferred port from basePort up when it takes
 * one and has none yet, unique across sites (§5.1).
 */
export function assignPorts(
  saved: Readonly<Record<string, SiteProcessSetting>>,
  templates: readonly ProcessTemplate[],
  basePort: number,
  held: ReadonlySet<number>,
): Record<string, SiteProcessSetting> {
  const missing = templates.filter(
    (template) => template.takesPort && saved[template.key]?.preferredPort == null,
  );
  const ports = preferredPorts(missing.length, basePort, held);
  const processes = { ...saved };
  for (const template of templates)
    processes[template.key] ??= { enabled: template.enabled, preferredPort: null };
  missing.forEach((template, i) => {
    processes[template.key] = { ...processes[template.key]!, preferredPort: ports[i] ?? null };
  });
  return processes;
}

/**
 * The user's switches, preferred ports and own commands applied (§10.1): `run` sets the user's command for a key, over
 * the detected and the recipe's, and `run: null` drops it again (and forgets a key nothing else has); `port` says
 * whether that command takes a port. NOT_FOUND for any other key the site doesn't have.
 */
export function withPatches(
  saved: Readonly<Record<string, SiteProcessSetting>>,
  templates: readonly (ProcessTemplate & { origin?: SiteProcess['origin'] })[],
  patches: ProcessPatches,
  name: string,
): Record<string, SiteProcessSetting> {
  const processes = { ...saved };
  for (const [key, patch] of Object.entries(patches)) {
    // What the key is below the user's own layer, which the patch changes: a key only the user has is no template.
    const template = templates.find((candidate) => candidate.key === key && candidate.origin !== 'personal');
    const before = processes[key];
    let current = before ?? { enabled: template?.enabled ?? true, preferredPort: null };
    if (patch.run === null) {
      current = { ...current };
      delete current.run;
      delete current.port;
    } else if (patch.run !== undefined) {
      current = { ...current, run: [...patch.run], port: patch.port ?? current.port ?? false };
    } else if (patch.port !== undefined) {
      if (!current.run)
        throw suiteError('INVALID_INPUT', `Only a process of your own says whether it takes a port`);
      current = { ...current, port: patch.port };
    }
    const own = current.run !== undefined;
    if (!template && !own) {
      if (patch.run === null && before !== undefined) {
        delete processes[key];
        continue;
      }
      throw suiteError('NOT_FOUND', `${name} has no process ${key}`);
    }
    const takesPort = own ? current.port === true : template!.takesPort;
    processes[key] = {
      ...current,
      enabled: patch.enabled ?? current.enabled,
      preferredPort: takesPort ? (patch.preferredPort ?? current.preferredPort) : null,
    };
  }
  if (Object.values(processes).filter((process) => process.run !== undefined).length > MAX_PERSONAL_PROCESSES)
    throw suiteError('INVALID_INPUT', `A site has at most ${MAX_PERSONAL_PROCESSES} processes of your own`);
  return processes;
}

/** The environment a Project's site attaches to: the one named, else the first tagged local (§4.5). */
export function environmentFor(environments: readonly ProjectEnvironment[], key: string | undefined): string {
  const environment =
    key === undefined
      ? environments.find((candidate) => candidate.tag === 'local')
      : environments.find((candidate) => candidate.key === key);
  if (key !== undefined && !environment) throw suiteError('NOT_FOUND', `Environment ${key} not found`);
  if (!environment || !LOCAL_TAGS.has(environment.tag))
    throw sitesError(
      'INVALID_INPUT',
      'A site attaches only to an environment tagged local, development or testing',
      'notLocalEnvironment',
    );
  return environment.key;
}

/** Whose safety-ladder rungs a site's risky action asks (§4.7): its environment's, else those of tag local. */
export const approvalContext = (record: SiteRecord): ApprovalContext =>
  record.projectId !== null && record.environmentKey !== null
    ? { projectId: record.projectId, environmentKey: record.environmentKey }
    : { tag: 'local', name: record.name };

/** A site's sites/site link in its Project's environment. */
export const linkOf = (projectId: string, environmentKey: string, siteId: string): ProjectLinkRef => ({
  projectId,
  environmentKey,
  applet: 'sites',
  kind: 'site',
  targetId: siteId,
});

/** A record for a folder that has no site yet: what detection and a new site start from. */
export const draftRecord = (rootPath: string, phpSetting = ''): SiteRecord => ({
  id: '',
  name: path.basename(rootPath) || rootPath,
  slug: 'site',
  rootPath,
  projectId: null,
  environmentKey: null,
  phpSetting,
  processes: {},
  branch: null,
  createdAt: '',
  updatedAt: '',
});
