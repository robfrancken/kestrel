import {
  MONITOR_PROJECT_IGNORES_MAX,
  MonitorProjectSectionSchema,
  suiteError,
  type MonitorProjectIgnore,
  type MonitorProjectSection,
  type MonitorScanTarget,
} from '@suite/contracts';

import { projectSection, readProjectFile, writeProjectFileSection } from '#core/projects/file';
import { isFolder } from '#core/projects/service';
import type { AppStore } from '#core/store/types';
import type { PrivateRules } from './inventory/private';

// Monitor applet design §4.6 step 2, §4.8 and MON-21 (WPs 16.10, 16.13): what the monitor needs of the local Projects.
// A Project's folder, and the project file's `monitor` key: a Project's own, or for a Server that of every Project
// linked to it. The file is read as the core sees it now: the one in the folder, or its last valid copy while it is
// invalid or the folder is gone (as deploy and code read their keys). A `monitor` key that fails its schema makes
// every package private until it is fixed (its patterns can't be known, and private names never leave), and expects
// no port to be public.

type Store = Pick<AppStore, 'projects' | 'projectLinks'>;

/** The Project's folder; NOT_FOUND for an unknown Project. */
export function projectRoot(store: Store, projectId: string): string {
  const record = store.projects.get(projectId);
  if (!record) throw suiteError('NOT_FOUND', `No Project ${projectId}`);
  return record.rootPath;
}

/** The Project's `monitor` key: null without one, `invalid` when it fails its schema. */
export async function monitorSection(
  store: Store,
  projectId: string,
): Promise<MonitorProjectSection | 'invalid' | null> {
  const record = store.projects.get(projectId);
  if (!record) return null;
  const missing = !(await isFolder(record.rootPath));
  const raw = await projectSection(store, { id: projectId, rootPath: record.rootPath, missing }, 'monitor');
  if (raw === undefined) return null;
  const parsed = MonitorProjectSectionSchema.safeParse(raw);
  return parsed.success ? parsed.data : 'invalid';
}

/** The target's Project, or every Project linked to a Server. */
const projectIdsOf = (store: Store, target: MonitorScanTarget): string[] =>
  'projectId' in target
    ? [target.projectId]
    : [
        ...new Set(
          store.projectLinks.forTarget('shared', 'server', target.serverId).map((link) => link.projectId),
        ),
      ];

/** The `monitor` keys of the target's Project, or of every Project linked to a Server. */
function sectionsOf(
  store: Store,
  target: MonitorScanTarget,
): Promise<(MonitorProjectSection | 'invalid' | null)[]> {
  return Promise.all(projectIdsOf(store, target).map((projectId) => monitorSection(store, projectId)));
}

const valid = (section: MonitorProjectSection | 'invalid' | null): section is MonitorProjectSection =>
  section !== null && section !== 'invalid';

/** The private-package rules for a scan of the target: its Project's, or every linked Project's for a Server. */
export async function privateRules(store: Store, target: MonitorScanTarget): Promise<PrivateRules> {
  const sections = await sectionsOf(store, target);
  return {
    patterns: sections.filter(valid).flatMap((section) => section.privatePackages ?? []),
    unknown: sections.includes('invalid'),
  };
}

/** The ports a Server's linked Projects expect to be public (`monitor.expectedPorts`): its publicPort findings' silence. */
export async function expectedPorts(store: Store, serverId: string): Promise<number[]> {
  const sections = await sectionsOf(store, { serverId });
  return [...new Set(sections.filter(valid).flatMap((section) => section.expectedPorts ?? []))];
}

/** A site check a linked Project's project file sets (`monitor.checks`, server observability), with its Project. */
export interface ProjectSiteCheck {
  projectId: string;
  site: string;
  path: string;
  expect: number | null;
}

/** The site checks of every Project linked to a Server: none from a `monitor` key that fails its schema. */
export async function siteChecks(store: Store, serverId: string): Promise<ProjectSiteCheck[]> {
  const projectIds = projectIdsOf(store, { serverId });
  const sections = await Promise.all(projectIds.map((projectId) => monitorSection(store, projectId)));
  return projectIds.flatMap((projectId, n) => {
    const section = sections[n] ?? null;
    return valid(section)
      ? (section.checks ?? []).map(({ site, path, expect }) => ({
          projectId,
          site,
          path,
          expect: expect ?? null,
        }))
      : [];
  });
}

/**
 * Changes the project file's team ignores (`monitor.ignore`), keeping the rest of the `monitor` key as written. A key
 * that fails its schema is refused, never replaced: its private packages and expected ports would go with it (security
 * review). No project file: INVALID_INPUT; an invalid one: PROJECT_FILE_INVALID (writeProjectFileSection's refusals).
 */
export async function writeMonitorIgnores(
  store: Store,
  projectId: string,
  change: (ignore: MonitorProjectIgnore[]) => MonitorProjectIgnore[],
): Promise<void> {
  const rootPath = projectRoot(store, projectId);
  const read = await readProjectFile(rootPath);
  const raw = read.state === 'ok' ? (read.file as Record<string, unknown>)['monitor'] : undefined;
  const current = MonitorProjectSectionSchema.safeParse(raw ?? {});
  if (!current.success)
    throw suiteError('PROJECT_FILE_INVALID', 'The project file’s monitor key is invalid', {
      hint: 'Fix the monitor key first, so the ignore doesn’t replace it.',
    });
  const ignore = change(current.data.ignore ?? []);
  if (ignore.length > MONITOR_PROJECT_IGNORES_MAX)
    throw suiteError(
      'INVALID_INPUT',
      `The project file holds at most ${MONITOR_PROJECT_IGNORES_MAX} ignores`,
    );
  const section = { ...((raw ?? {}) as Record<string, unknown>), ignore };
  if (!MonitorProjectSectionSchema.safeParse(section).success)
    throw suiteError('INVALID_INPUT', 'The project file’s monitor key wouldn’t be valid');
  await writeProjectFileSection(rootPath, 'monitor', section);
}
