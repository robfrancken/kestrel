import type { CoreClient } from '@suite/rpc';

import { folderOf } from './paths';

// The folder the open and save dialogs start in (database 1.x §6.1, E12; amendment 4: no project-file key). The
// first that is known of: the tab's own file's folder; the last folder used for SQL files in the active Project; the
// active Project's root; the last folder used without a Project; else the dialog's own default. There is no
// folder-existence call: when a folder is gone, the OS dialog falls back on its own (coordinator decision 5).

export const LAST_FOLDER_KEY = 'query.lastFolder';
export const projectFolderKey = (projectId: string): string => `${LAST_FOLDER_KEY}:${projectId}`;

export function defaultFolder(input: {
  tabFile: string | null;
  project: { lastFolder: string | null; rootPath: string | null } | null;
  lastFolder: string | null;
}): string | undefined {
  const { tabFile, project, lastFolder } = input;
  if (tabFile !== null) return folderOf(tabFile);
  if (project !== null) return project.lastFolder ?? project.rootPath ?? lastFolder ?? undefined;
  return lastFolder ?? undefined;
}

type Core = Pick<CoreClient, 'uiState' | 'projects'>;

const stringOrNull = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;

async function lastFolderAt(core: Core, key: string): Promise<string | null> {
  return stringOrNull((await core.uiState.get({ key }).catch(() => ({ value: null }))).value);
}

/** defaultFolder with what uiState and the active Project hold now. */
export async function resolveDefaultFolder(
  core: Core,
  tabFile: string | null,
  projectId: string | null,
): Promise<string | undefined> {
  if (tabFile !== null) return folderOf(tabFile);
  const lastFolder = await lastFolderAt(core, LAST_FOLDER_KEY);
  if (projectId === null) return defaultFolder({ tabFile, project: null, lastFolder });
  const [projectLast, project] = await Promise.all([
    lastFolderAt(core, projectFolderKey(projectId)),
    core.projects.get({ projectId }).catch(() => null),
  ]);
  return defaultFolder({
    tabFile,
    project: { lastFolder: projectLast, rootPath: project?.rootPath ?? null },
    lastFolder,
  });
}

/** Remembers the folder of a file opened or saved: for the active Project when there is one, else without. */
export async function rememberFolder(core: Core, file: string, projectId: string | null): Promise<void> {
  const key = projectId === null ? LAST_FOLDER_KEY : projectFolderKey(projectId);
  await core.uiState.set({ key, value: folderOf(file) });
}
