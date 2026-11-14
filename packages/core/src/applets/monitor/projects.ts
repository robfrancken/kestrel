import {
  MonitorProjectSectionSchema,
  suiteError,
  type MonitorProjectSection,
  type MonitorScanTarget,
} from '@suite/contracts';

import { readProjectFile } from '#core/projects/file';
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
async function sectionOf(store: Store, projectId: string): Promise<MonitorProjectSection | 'invalid' | null> {
  const record = store.projects.get(projectId);
  if (!record) return null;
  const file = (await isFolder(record.rootPath)) ? await readProjectFile(record.rootPath) : null;
  const source =
    file?.state === 'ok'
      ? file.file
      : file === null || file.state === 'invalid'
        ? (record.data.lastGoodFile ?? null)
        : null;
  const raw = (source as Record<string, unknown> | null)?.['monitor'];
  if (raw === undefined) return null;
  const parsed = MonitorProjectSectionSchema.safeParse(raw);
  return parsed.success ? parsed.data : 'invalid';
}

/** The `monitor` keys of the target's Project, or of every Project linked to a Server. */
function sectionsOf(
  store: Store,
  target: MonitorScanTarget,
): Promise<(MonitorProjectSection | 'invalid' | null)[]> {
  const projectIds =
    'projectId' in target
      ? [target.projectId]
      : [
          ...new Set(
            store.projectLinks.forTarget('shared', 'server', target.serverId).map((link) => link.projectId),
          ),
        ];
  return Promise.all(projectIds.map((projectId) => sectionOf(store, projectId)));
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
