import path from 'node:path';

import type { CorePaths } from '../services';
import type { AppStore, SqlFileGrant } from '../store/types';
import { invalidFile } from './errors';
import { identityOf } from './identity';
import { realPathOf, requireAbsolute, resolveFile } from './paths';

// ROB-89: the core reads, writes and stats only the SQL files the user chose. Grants come from the main process, over
// the parent port, for the .sql files its dialogs with a filter for .sql alone returned and the OS opened with the app
// (server/ports.ts): never from a renderer. Only a real path (links resolved) ending in .sql is granted, so a key or
// script picked in another dialog, or a .sql link to one, never is. A grant is the file's real path when it was chosen,
// so a link changed later can't widen it; another path to the same folder (identity.ts) still matches. It lasts
// GRANT_DAYS from when the file was last chosen, read or written, survives restarts (the store), and sqlFiles.forget
// (Clear recent files) ends every one no window's file tab holds.

export const GRANT_DAYS = 90;
const isSqlPath = (file: string): boolean => path.extname(file).toLowerCase() === '.sql';
const DAY_MS = 24 * 60 * 60 * 1000;
/** A grant in use is written back at most once a day: sqlFiles.stat runs on every window focus. */
const REFRESH_MS = DAY_MS;

export interface SqlFileGrants {
  /** Main's: the user chose these files. Paths that aren't absolute, can't be resolved or aren't .sql are skipped. */
  grant(paths: readonly string[]): Promise<void>;
  /** INVALID_INPUT `notChosen` unless the file at `real` was chosen and in use within GRANT_DAYS; refreshes it. */
  require(real: string, name: string): Promise<void>;
  /** sqlFiles.forget: ends every grant except those of the files in `keep` and in any window's saved tabs. */
  forget(keep: readonly string[]): Promise<void>;
}

/** What a grant records of a chosen path: its real path then (links resolved), and its folder's identity then. */
export interface ChosenPath {
  path: string;
  folderId: string | null;
}

/** The chosen path an absolute input names; null when it isn't absolute or can't be resolved. */
export async function chosenPathOf(input: string): Promise<ChosenPath | null> {
  if (!path.isAbsolute(input)) return null;
  let real: string;
  try {
    real = await realPathOf(path.resolve(input));
  } catch {
    return null;
  }
  return { path: real, folderId: await identityOf(path.dirname(real)) };
}

/**
 * The grant among `named` (those with the name of the file at `real`) for that file: the same real path, or the same
 * folder by identity (another path to it, identity.ts).
 */
export async function matchChosen<T extends ChosenPath>(
  real: string,
  named: readonly T[],
): Promise<T | null> {
  const exact = named.find((grant) => grant.path === real);
  if (exact !== undefined || named.length === 0) return exact ?? null;
  const folderId = await identityOf(path.dirname(real));
  return folderId === null ? null : (named.find((grant) => grant.folderId === folderId) ?? null);
}

/**
 * resolveFile, then the grant: the app's own folders are refused first (also for a file the user chose), then a
 * file the user didn't choose (`notChosen`).
 */
export async function resolveChosenFile(
  input: string,
  deps: { paths: CorePaths; grants: SqlFileGrants },
): Promise<{ path: string; real: string; id: string | null }> {
  const resolved = await resolveFile(input, deps.paths);
  await deps.grants.require(resolved.real, path.basename(resolved.path));
  return resolved;
}

/**
 * The files the saved windows' tabs are backed by (a query tab's payload `file.path`, database 1.x §6.2): every
 * window's, open or restored on the next start, not just the one asking. Payloads are the renderer's, so anything
 * else there is skipped; they only keep grants that exist, never add one.
 */
function savedFileTabs(workspace: AppStore['workspace']): string[] {
  const found: string[] = [];
  for (const windowId of workspace.listWindows())
    for (const bucket of workspace.load(windowId)?.database.connections ?? [])
      for (const tab of bucket.tabs) {
        const file = (tab.payload as { file?: { path?: unknown } } | null)?.file;
        if (typeof file?.path === 'string' && file.path !== '') found.push(file.path);
      }
  return found;
}

export function createSqlFileGrants(deps: {
  store: Pick<AppStore, 'sqlFileGrants' | 'workspace'>;
  now?: () => Date;
}): SqlFileGrants {
  const grants = deps.store.sqlFileGrants;
  const now = deps.now ?? (() => new Date());
  const cutoff = () => new Date(now().getTime() - GRANT_DAYS * DAY_MS).toISOString();

  /**
   * The live grant for the file at `real`: same name, and the same folder by real path or by identity. Never for a
   * real path that isn't .sql, whatever the store holds (an OS-opened .sql link to another file, granted as its target
   * before grants needed .sql).
   */
  async function find(real: string): Promise<SqlFileGrant | null> {
    if (!isSqlPath(real)) return null;
    const since = cutoff();
    return matchChosen(
      real,
      grants.named(path.basename(real)).filter((grant) => grant.openedAt >= since),
    );
  }

  grants.prune(cutoff());
  return {
    async grant(paths) {
      const openedAt = now().toISOString();
      for (const input of paths) {
        const chosen = await chosenPathOf(input);
        if (chosen !== null && isSqlPath(chosen.path)) grants.put({ ...chosen, openedAt });
      }
      grants.prune(cutoff());
    },
    async require(real, name) {
      const grant = await find(real);
      if (grant === null)
        throw invalidFile(
          'notChosen',
          `${name} wasn't chosen in an open or save dialog`,
          'Open it again with File → Open…, or save it with Save as file…',
        );
      const at = now();
      if (at.getTime() - Date.parse(grant.openedAt) >= REFRESH_MS)
        grants.put({ ...grant, openedAt: at.toISOString() });
    },
    async forget(keep) {
      const kept: string[] = [];
      for (const input of new Set([...keep, ...savedFileTabs(deps.store.workspace)])) {
        try {
          requireAbsolute(input);
          const grant = await find(await realPathOf(path.resolve(input)));
          if (grant !== null) kept.push(grant.path);
        } catch {
          // A path that can't be resolved keeps nothing.
        }
      }
      grants.retain(kept);
    },
  };
}
