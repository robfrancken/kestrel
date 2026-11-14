import { MonitorProjectSectionSchema, suiteError, type MonitorScanTarget } from '@suite/contracts';

import { readProjectFile } from '#core/projects/file';
import { isFolder } from '#core/projects/service';
import type { AppStore } from '#core/store/types';
import type { PrivateRules } from './inventory/private';

// Monitor applet design §4.6 step 2 and MON-21 (WP 16.10): what a scan needs of the local Projects. A Project's folder,
// and the project file's `monitor.privatePackages`: a Project's own, or for a Server those of every Project linked to
// it. The file is read as the core sees it now: the one in the folder, or its last valid copy while it is invalid or
// the folder is gone (as deploy and code read their keys). A `monitor` key that fails its schema makes every package
// private until it is fixed: its patterns can't be known, and private names never leave.

type Store = Pick<AppStore, 'projects' | 'projectLinks'>;

/** The Project's folder; NOT_FOUND for an unknown Project. */
export function projectRoot(store: Store, projectId: string): string {
  const record = store.projects.get(projectId);
  if (!record) throw suiteError('NOT_FOUND', `No Project ${projectId}`);
  return record.rootPath;
}

async function sectionOf(store: Store, projectId: string): Promise<PrivateRules> {
  const record = store.projects.get(projectId);
  if (!record) return { patterns: [], unknown: false };
  const file = (await isFolder(record.rootPath)) ? await readProjectFile(record.rootPath) : null;
  const source =
    file?.state === 'ok'
      ? file.file
      : file === null || file.state === 'invalid'
        ? (record.data.lastGoodFile ?? null)
        : null;
  const raw = (source as Record<string, unknown> | null)?.['monitor'];
  if (raw === undefined) return { patterns: [], unknown: false };
  const parsed = MonitorProjectSectionSchema.safeParse(raw);
  return parsed.success
    ? { patterns: parsed.data.privatePackages ?? [], unknown: false }
    : { patterns: [], unknown: true };
}

/** The private-package rules for a scan of the target: its Project's, or every linked Project's for a Server. */
export async function privateRules(store: Store, target: MonitorScanTarget): Promise<PrivateRules> {
  const projectIds =
    'projectId' in target
      ? [target.projectId]
      : [
          ...new Set(
            store.projectLinks.forTarget('shared', 'server', target.serverId).map((link) => link.projectId),
          ),
        ];
  const rules = await Promise.all(projectIds.map((projectId) => sectionOf(store, projectId)));
  return {
    patterns: rules.flatMap((rule) => rule.patterns),
    unknown: rules.some((rule) => rule.unknown),
  };
}
