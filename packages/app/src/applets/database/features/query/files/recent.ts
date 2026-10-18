import type { CoreClient } from '@suite/rpc';

import { samePath, type Platform } from './paths';

// Recent files (database 1.x §6.1, E12): the last 20 opened or saved, newest first, in uiState `query.recentFiles`.
// What uiState holds is checked, since any window (or a hand-edited store) may have written it.

export interface RecentFile {
  path: string;
  openedAt: string;
}

export const RECENT_LIMIT = 20;
export const RECENT_KEY = 'query.recentFiles';

/** The list with `path` first (once), at most RECENT_LIMIT long. */
export function addRecent(
  list: readonly RecentFile[],
  path: string,
  now: string,
  platform: Platform,
): RecentFile[] {
  return [{ path, openedAt: now }, ...removeRecent(list, path, platform)].slice(0, RECENT_LIMIT);
}

export function removeRecent(list: readonly RecentFile[], path: string, platform: Platform): RecentFile[] {
  return list.filter((entry) => !samePath(entry.path, path, platform));
}

/** The valid entries of what uiState holds. */
export function parseRecent(value: unknown): RecentFile[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (entry): entry is RecentFile =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as RecentFile).path === 'string' &&
        (entry as RecentFile).path !== '' &&
        typeof (entry as RecentFile).openedAt === 'string',
    )
    .map(({ path, openedAt }) => ({ path, openedAt }))
    .slice(0, RECENT_LIMIT);
}

type UiState = Pick<CoreClient, 'uiState'>;

export async function loadRecent(core: UiState): Promise<RecentFile[]> {
  return parseRecent((await core.uiState.get({ key: RECENT_KEY })).value);
}

/** Applies `change` to the stored list and saves it. */
export async function updateRecent(
  core: UiState,
  change: (list: RecentFile[]) => RecentFile[],
): Promise<RecentFile[]> {
  const next = change(await loadRecent(core));
  await core.uiState.set({ key: RECENT_KEY, value: next });
  return next;
}
