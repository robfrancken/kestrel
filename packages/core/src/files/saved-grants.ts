import { homedir } from 'node:os';
import path from 'node:path';

import { withBrand } from '@suite/brand';

import type { CorePaths, Logger } from '../services';
import type { AppStore, SavedPathGrant, SavedPathKind } from '../store/types';
import { invalidFile } from './errors';
import { chosenPathOf, resolveGranted } from './grants';
import { foldCase, remoteLocation, type RemoteAllowed } from './paths';
import { savedPaths, type SavedPath } from './saved-paths';

// ROB-121: the core opens a saved SQLite database file, reads a saved TLS or SSH key, and works in a project folder
// only where the user chose that path for that use (its kind) in one of main's dialogs, or OS-opened the database
// file. Grants come over the parent port (server/ports.ts), never from a renderer, and match as SQL file grants do
// (grants.ts): the real path when chosen, or the same name in a folder of the same identity, so a link changed later
// can't widen one. They last while a saved record holds the path (sweep). Before any check touches the disk, the text
// of the path must fit a grant of that kind, by its own name or the name it was chosen by, so a network path no grant
// could match touches nothing; a link on its way may lead into a remote location only where such a grant is (re-check
// of #106 (ROB-121)): resolveGranted, as for every kind of grant.
//
// The first start after the upgrade grants the paths saved connections and servers hold (seed). Before, the core
// opened all of them, so that loses nothing. It runs once, keyed by the store's seed marker, never by uiState: the
// renderer can write that (uiState.set), and resetting a marker there would turn planted paths into grants. Before the
// first call is served, the paths are listed and the marker taken in one store transaction (snapshotSeed); the seed
// grants only that list, so a path saved while it runs, which may come from a compromised renderer, is never seeded
// (ROB-121, the security review of #115). A seed cut short (a quit, a store error) resumes the rest of the list at the
// next start, never the records as they are then; granting a path twice changes nothing.

/** How long a grant no saved record holds is kept from its choice: long enough for a pick the form hasn't saved yet. */
export const UNHELD_GRANT_MS = 60 * 60 * 1000;
/** How many paths the seed resolves at once, so one on a hung mount holds up only its own turn (#115's review). */
const SEED_CONCURRENCY = 4;

/** Where to choose a path of each kind again. */
const HINTS: Record<SavedPathKind, string> = {
  database: 'Edit the connection and choose the file with Browse…',
  key: 'Edit the connection or server and choose the key with Browse…',
  project: 'Choose the folder again (Locate… for a Project, Local folder… for a code run)',
  sync: 'Choose the folder again in Settings → Sync',
};

/** INVALID_INPUT `notChosen` for a saved path of `kind`, naming the file only; `hint` says where to choose it again. */
const notChosen = (kind: SavedPathKind, name: string, hint = HINTS[kind]) =>
  invalidFile('notChosen', withBrand(`${name} wasn't chosen in {brand}`), hint);

/**
 * A saved path as an absolute one: `~`, `~/x` and `~\x` in `home` (as the driver and the ssh package expand them), an
 * absolute path resolved, and null for anything else (a relative path, `~user`, ssh's `%` tokens), which no picker
 * produces.
 */
export function expandHome(input: string, home: string = homedir()): string | null {
  if (input === '~') return path.resolve(home);
  if (input.startsWith('~/') || input.startsWith('~\\')) return path.join(home, input.slice(2));
  return path.isAbsolute(input) ? path.resolve(input) : null;
}

export interface SavedPathGrants {
  /** Main's: the user chose these for `kind`. Paths that aren't absolute or can't be resolved are skipped. */
  grant(kind: SavedPathKind, paths: readonly string[]): Promise<void>;
  /**
   * The real path of the saved `input` (`~` expanded), checked, for the caller to use instead: INVALID_INPUT
   * `notChosen` unless a grant of `kind` has it, with `hint` (default: the kind's own) saying where to choose it again,
   * and `appData` inside the app's own folders (resolveFile; also for a path the user chose).
   */
  require(kind: SavedPathKind, input: string, hint?: string): Promise<string>;
  /**
   * Once per data folder (the store's seed marker), before any call is served: lists the paths connections and servers
   * hold as the seed's list; returns whether it did. Synchronous: it reads the store only.
   */
  snapshotSeed(): boolean;
  /**
   * Grants the paths on the seed's list (snapshotSeed), and only those, SEED_CONCURRENCY at a time; returns how many.
   * Each leaves the list once granted, or once it never can be (a network, relative or unresolvable path); one whose
   * grant fails otherwise stays for the next start.
   */
  seed(): Promise<number>;
  /**
   * Drops the grants no saved record holds, chosen UNHELD_GRANT_MS ago or more; returns how many. Touches no disk:
   * paths compare as text, case-folded where `require`'s text check folds them (foldCase).
   */
  sweep(): number;
  /**
   * Drops the grants of `kind` for `input` (`~` expanded), chosen by that path or resolved to it, now that the record
   * which held it is gone, unless another saved record still holds it; returns how many. Touches no disk, as sweep.
   */
  revoke(kind: SavedPathKind, input: string): number;
}

export function createSavedPathGrants(deps: {
  store: AppStore;
  paths: CorePaths;
  now?: () => Date;
  home?: string;
  logger?: Logger;
  /** Whose text rules require's text check and the sweep follow: the host's; tests give another. */
  platform?: NodeJS.Platform;
}): SavedPathGrants {
  const grants = deps.store.savedPathGrants;
  const now = deps.now ?? (() => new Date());
  const home = deps.home ?? homedir();
  const platform = deps.platform ?? process.platform;

  /** The grant of `kind` for the absolute `input` as it resolves now; null when it can't be resolved. */
  async function grantFor(
    kind: SavedPathKind,
    input: string,
    remote?: RemoteAllowed,
  ): Promise<SavedPathGrant | null> {
    const chosen = await chosenPathOf(input, remote);
    return chosen === null
      ? null
      : { kind, ...chosen, chosen: path.resolve(input), chosenAt: now().toISOString() };
  }

  /**
   * Grants one path of the seed's list and takes it off the list; returns the grant's key, or null when it can never
   * be granted. A path whose grant fails stays on the list (logged), and null is returned; a store error is thrown.
   */
  async function seedOne(kind: SavedPathKind, held: string): Promise<string | null> {
    let grant: SavedPathGrant | null;
    try {
      // A network path needs a pick: the seed reaches no host, also through a link on the way (remote: never).
      const expanded = expandHome(held, home);
      grant =
        expanded === null || remoteLocation(expanded) !== null
          ? null
          : await grantFor(kind, expanded, () => false);
    } catch (error) {
      // The path stays on the list for the next start, and the others go on (named never: it may be anything).
      deps.logger?.warn('A saved path could not be granted', {
        kind,
        name: error instanceof Error ? error.name : typeof error,
      });
      return null;
    }
    if (grant !== null) grants.put(grant);
    grants.removePendingSeed(kind, held);
    return grant === null ? null : `${kind}:${grant.path}`;
  }

  // Held as text, after `~` expansion, and folded as require's text check folds it: nothing on the disk is touched at
  // start, and a record holding ~/DB/app.sqlite keeps the grant chosen as …/db/app.sqlite where case folds.
  const key = (kind: SavedPathKind, text: string): string => `${kind}:${foldCase(text, platform)}`;

  /** Drops each grant `drop` picks that no saved record holds; returns how many. */
  function dropUnheld(drop: (grant: SavedPathGrant) => boolean): number {
    const held = new Set(
      savedPaths(deps.store).flatMap(({ kind, path: text }) => {
        const expanded = expandHome(text, home);
        return expanded === null ? [] : [key(kind, expanded)];
      }),
    );
    let dropped = 0;
    for (const grant of grants.all()) {
      if (!drop(grant)) continue;
      if (held.has(key(grant.kind, grant.chosen)) || held.has(key(grant.kind, grant.path))) continue;
      grants.remove(grant.kind, grant.path);
      dropped++;
    }
    return dropped;
  }

  return {
    async grant(kind, paths) {
      for (const input of paths) {
        const grant = await grantFor(kind, input);
        if (grant !== null) grants.put(grant);
      }
    },
    async require(kind, input, hint) {
      const expanded = expandHome(input, home);
      if (expanded === null) throw notChosen(kind, path.basename(input), hint);
      const { real } = await resolveGranted(expanded, {
        paths: deps.paths,
        live: grants.all().filter((grant) => grant.kind === kind),
        named: (name) => grants.named(kind, name),
        notChosen: (name) => notChosen(kind, name, hint),
        platform,
      });
      return real;
    },
    snapshotSeed() {
      let listed: SavedPath[];
      try {
        listed = savedPaths(deps.store);
      } catch (error) {
        // A record that can't be listed never stops the start: the marker is still consumed, and users pick again
        // (ROB-121). Logged by the error's name only, as the record may hold anything.
        deps.logger?.warn('The saved paths could not be listed for the seed', {
          name: error instanceof Error ? error.name : typeof error,
        });
        return grants.snapshotSeed([]);
      }
      // Projects are trusted from the store, and code folder tabs are window state: those ask again (ROB-121). Sync
      // came after the grants, so its folder was always chosen with one.
      return grants.snapshotSeed(listed.filter(({ kind }) => kind !== 'project' && kind !== 'sync'));
    },
    async seed() {
      const pending = grants.pendingSeed();
      const added = new Set<string>();
      const storeErrors: unknown[] = [];
      let next = 0;
      // SEED_CONCURRENCY turns take the next path each. A store error stops the seed: no path starts after it, those
      // under way finish, and the rest of the list waits for the next start.
      const turn = async (): Promise<void> => {
        while (storeErrors.length === 0 && next < pending.length) {
          const { kind, path: held } = pending[next++]!;
          try {
            const key = await seedOne(kind, held);
            if (key !== null) added.add(key);
          } catch (error) {
            storeErrors.push(error);
          }
        }
      };
      await Promise.all(Array.from({ length: SEED_CONCURRENCY }, turn));
      if (storeErrors.length > 0) throw storeErrors[0];
      return added.size;
    },
    sweep() {
      const since = now().getTime() - UNHELD_GRANT_MS;
      return dropUnheld((grant) => Date.parse(grant.chosenAt) <= since);
    },
    revoke(kind, input) {
      const expanded = expandHome(input, home);
      if (expanded === null) return 0;
      const wanted = key(kind, expanded);
      return dropUnheld(
        (grant) => key(grant.kind, grant.chosen) === wanted || key(grant.kind, grant.path) === wanted,
      );
    },
  };
}
