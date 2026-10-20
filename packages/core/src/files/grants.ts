import path from 'node:path';

import type { CorePaths } from '../services';
import type { AppStore, SqlFileGrant } from '../store/types';
import { invalidFile } from './errors';
import { identityOf } from './identity';
import {
  foldCase,
  pathOf,
  realPathOf,
  remoteLocation,
  requireAbsolute,
  resolveFile,
  type RemoteAllowed,
  type ResolvedFile,
} from './paths';

// ROB-89: the core reads, writes and stats only the SQL files the user chose. Grants come from the main process, over
// the parent port, for the .sql files its dialogs with a filter for .sql alone returned and the OS opened with the app
// (server/ports.ts): never from a renderer. Only a real path (links resolved) ending in .sql is granted, so a key or
// script picked in another dialog, or a .sql link to one, never is. A grant is the file's real path when it was chosen,
// so a link changed later can't widen it; another path to the same folder (identity.ts) still matches. It lasts
// GRANT_DAYS from when the file was last chosen, read or written, survives restarts (the store), and sqlFiles.forget
// (Clear recent files) ends every one no window's file tab holds. Before any of that touches the disk, the text of
// the path must fit a grant (couldMatch; review of #102), and a link on its way may lead into a remote location only
// where such a grant is (remoteAllowed; re-check of #106 (ROB-121)). resolveGranted makes those checks for every kind
// of grant: these, the transfer and import/export methods' (path-grants.ts) and saved paths' (saved-grants.ts).

export const GRANT_DAYS = 90;
const isSqlPath = (file: string): boolean => path.extname(file).toLowerCase() === '.sql';
const DAY_MS = 24 * 60 * 60 * 1000;
/** A grant in use is written back at most once a day: sqlFiles.stat runs on every window focus. */
const REFRESH_MS = DAY_MS;
/** The most chosen paths kept for the text check (`chosenNow`); older ones still match by their stored real name. */
const CHOSEN_NOW_MAX = 1000;

export interface SqlFileGrants {
  /** Main's: the user chose these files. Paths that aren't absolute, can't be resolved or aren't .sql are skipped. */
  grant(paths: readonly string[]): Promise<void>;
  /**
   * The file `input` names, checked (resolveGranted): `notChosen` from its text alone when no live grant could match
   * it, nothing touched; `appData` inside the app's own folders, also for a file the user chose; then `notChosen` for
   * a file the user didn't choose. Refreshes the grant it matched.
   */
  resolve(input: string, paths: CorePaths): Promise<ResolvedFile>;
  /**
   * The remote locations a link on `input`'s way may lead into: those of the live grants that could match it
   * (remoteAllowed).
   */
  remoteAllowedFor(input: string): RemoteAllowed;
  /** sqlFiles.forget: ends every grant except those of the files in `keep` and in any window's saved tabs. */
  forget(keep: readonly string[]): Promise<void>;
}

/** What a grant records of a chosen path: its real path then (links resolved), and its folder's identity then. */
export interface ChosenPath {
  path: string;
  folderId: string | null;
}

/**
 * The chosen path an absolute input names; null when it isn't absolute or can't be resolved. Main's dialog already
 * reached the path, so a link on its way may lead anywhere (`remote`) but /proc.
 */
export async function chosenPathOf(
  input: string,
  remote: RemoteAllowed = () => true,
): Promise<ChosenPath | null> {
  if (!path.isAbsolute(input)) return null;
  let real: string;
  try {
    real = await realPathOf(path.resolve(input), remote);
  } catch {
    return null;
  }
  return { path: real, folderId: await identityOf(path.dirname(real)) };
}

/** A grant as text: the real path it recorded and, where the core still knows it, the path main chose it by. */
export interface GrantText {
  path: string;
  chosen?: string;
}

/** The paths a grant has as text: its real path, and the one it was chosen by where that is known. */
const textsOf = (grant: GrantText): string[] =>
  grant.chosen === undefined ? [grant.path] : [grant.path, grant.chosen];

/**
 * The grants among `grants` that could match `input`, judged from the text alone (review of #102), as `path.resolve`
 * leaves it, since that is what the disk access uses: those with its file name (folded where the platform folds case),
 * and for a remote path (remoteLocation) also its location. The checks after this resolve the path on the disk, so a
 * path no grant could match never makes the core reach an SMB share (on Windows that sends the user's NTLM hash) or
 * mount an automounted folder.
 */
export function fittingGrants<T extends GrantText>(
  input: string,
  grants: readonly T[],
  platform: NodeJS.Platform = process.platform,
): T[] {
  const paths = pathOf(platform);
  const name = foldCase(paths.basename(paths.resolve(input)), platform);
  const remote = remoteLocation(input, platform);
  return grants.filter((grant) =>
    textsOf(grant).some(
      (text) =>
        foldCase(paths.basename(text), platform) === name &&
        (remote === null || remoteLocation(text, platform) === remote),
    ),
  );
}

/** Whether one of `grants` could match `input`, judged from the text alone (fittingGrants). */
export const couldMatch = (
  input: string,
  grants: readonly GrantText[],
  platform: NodeJS.Platform = process.platform,
): boolean => fittingGrants(input, grants, platform).length > 0;

/**
 * Re-check of #106 (ROB-121): the remote locations (remoteLocation) a link on the way to one of `grants` may lead into,
 * for realPathOf: those of the grants' own paths, real or as chosen. A link anywhere else remote is refused before it
 * is followed, so a link to / can't take a granted name to /net/<host>/….
 */
export function remoteAllowed(
  grants: readonly GrantText[],
  platform: NodeJS.Platform = process.platform,
): RemoteAllowed {
  const locations = new Set(grants.flatMap(textsOf).flatMap((text) => remoteLocation(text, platform) ?? []));
  return (location) => locations.has(location);
}

/** INVALID_INPUT `notChosen` for a SQL file. */
const sqlNotChosen = (name: string) =>
  invalidFile(
    'notChosen',
    `${name} wasn't chosen in an open or save dialog`,
    'Open it again with File → Open…, or save it with Save as file…',
  );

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
 * The checks every kind of grant makes of a path, in this order, so a path no grant could match touches nothing on
 * the disk: INVALID_INPUT unless `input` is absolute; `notChosen` unless one of the `live` grants could match its text
 * (fittingGrants; review of #102); resolveFile, where a link on the way may lead into a remote location only where one
 * of those grants is (remoteAllowed; re-check of #106 (ROB-121)), and `appData` inside the app's own folders, also for
 * a path the user chose; then `notChosen` unless one of the grants `named` gives for the real path's name has it
 * (matchChosen). Each caller gives only its own grants and its own `notChosen`, which names the file and says where
 * to choose it again; `platform` is whose text rules apply (the host's; tests give another).
 */
export async function resolveGranted<T extends ChosenPath>(
  input: string,
  check: {
    paths: CorePaths;
    /** The caller's live grants, as text. */
    live: readonly GrantText[];
    /** The caller's live grants for files named `name`. */
    named(name: string): readonly T[];
    notChosen(name: string): Error;
    platform?: NodeJS.Platform;
  },
): Promise<ResolvedFile & { grant: T }> {
  requireAbsolute(input);
  const fitting = fittingGrants(input, check.live, check.platform);
  if (fitting.length === 0) throw check.notChosen(path.basename(input));
  const resolved = await resolveFile(input, check.paths, remoteAllowed(fitting, check.platform));
  const grant = await matchChosen(resolved.real, check.named(path.basename(resolved.real)));
  if (grant === null) throw check.notChosen(path.basename(resolved.path));
  return { ...resolved, grant };
}

/** The SQL file `input` names, checked against the user's choices (SqlFileGrants.resolve). */
export const resolveChosenFile = (
  input: string,
  deps: { paths: CorePaths; grants: SqlFileGrants },
): Promise<ResolvedFile> => deps.grants.resolve(input, deps.paths);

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
  // The paths main chose this session's grants by, which the store doesn't keep: a .sql link chosen by its own name
  // fits the text check by that name. After a restart only the stored real names do.
  let chosenNow: GrantText[] = [];
  /** The stored grants for files named `name` that are still live (GRANT_DAYS). */
  const stored = (name: string): SqlFileGrant[] => {
    const since = cutoff();
    return grants.named(name).filter((grant) => grant.openedAt >= since);
  };
  /** The live grants a check of `input` goes by: the stored ones with its name, and this session's choices. */
  const live = (input: string): GrantText[] => [...stored(path.basename(path.resolve(input))), ...chosenNow];
  const fits = (input: string): boolean => couldMatch(input, live(input));
  const remoteFor = (input: string): RemoteAllowed => remoteAllowed(fittingGrants(input, live(input)));
  /**
   * The live grants that may be for a file named `name`. None for a name that isn't .sql, whatever the store holds (an
   * OS-opened .sql link to another file, granted as its target before grants needed .sql).
   */
  const named = (name: string): SqlFileGrant[] => (isSqlPath(name) ? stored(name) : []);
  /** The live grant for the file at `real`: same name, and the same folder by real path or by identity. */
  const find = (real: string): Promise<SqlFileGrant | null> => matchChosen(real, named(path.basename(real)));
  /** Starts a grant's GRANT_DAYS again, writing it back at most once a day (REFRESH_MS). */
  const refresh = (grant: SqlFileGrant): void => {
    const at = now();
    if (at.getTime() - Date.parse(grant.openedAt) >= REFRESH_MS)
      grants.put({ ...grant, openedAt: at.toISOString() });
  };

  grants.prune(cutoff());
  return {
    async grant(paths) {
      const openedAt = now().toISOString();
      for (const input of paths) {
        const chosen = await chosenPathOf(input);
        if (chosen === null || !isSqlPath(chosen.path)) continue;
        grants.put({ ...chosen, openedAt });
        chosenNow.push({ path: chosen.path, chosen: path.resolve(input) });
      }
      chosenNow = chosenNow.slice(-CHOSEN_NOW_MAX);
      grants.prune(cutoff());
    },
    async resolve(input, paths) {
      const { grant, ...resolved } = await resolveGranted(input, {
        paths,
        live: live(input),
        named,
        notChosen: sqlNotChosen,
      });
      refresh(grant);
      return resolved;
    },
    remoteAllowedFor: remoteFor,
    async forget(keep) {
      const kept: string[] = [];
      for (const input of new Set([...keep, ...savedFileTabs(deps.store.workspace)])) {
        try {
          requireAbsolute(input);
          if (!fits(input)) continue;
          const grant = await find(await realPathOf(path.resolve(input), remoteFor(input)));
          if (grant !== null) kept.push(grant.path);
        } catch {
          // A path that can't be resolved keeps nothing.
        }
      }
      grants.retain(kept);
      chosenNow = chosenNow.filter((grant) => kept.includes(grant.path));
    },
  };
}
