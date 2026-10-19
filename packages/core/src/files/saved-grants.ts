import { homedir } from 'node:os';
import path from 'node:path';

import { withBrand } from '@suite/brand';

import type { CorePaths } from '../services';
import type { AppStore, SavedPathKind } from '../store/types';
import { invalidFile } from './errors';
import { chosenPathOf, couldMatch, matchChosen, remoteAllowed } from './grants';
import { remoteLocation, resolveFile, type RemoteAllowed } from './paths';
import { savedPaths } from './saved-paths';

// ROB-121: the core opens a saved SQLite database file, reads a saved TLS or SSH key, and works in a project folder
// only where the user chose that path for that use (its kind) in one of main's dialogs, or OS-opened the database
// file. Grants come over the parent port (server/ports.ts), never from a renderer, and match as SQL file grants do
// (grants.ts): the real path when chosen, or the same name in a folder of the same identity, so a link changed later
// can't widen one. They last while a saved record holds the path (sweep). Before any check touches the disk, the text
// of the path must fit a grant of that kind (couldMatch), by its own name or the name it was chosen by, so a network
// path no grant could match touches nothing; a link on its way may lead into a remote location only where such a
// grant is (remoteAllowed; follow-up A of #106).
//
// The first start after the upgrade grants the paths saved connections and servers hold (seed). Before, the core
// opened all of them, so that loses nothing. It runs once, keyed by the store's seed marker, never by uiState: the
// renderer can write that (uiState.set), and resetting a marker there would turn planted paths into grants.

/** How long a grant no saved record holds is kept from its choice: long enough for a pick the form hasn't saved yet. */
export const UNHELD_GRANT_MS = 60 * 60 * 1000;

/** Where to choose a path of each kind again. */
const HINTS: Record<SavedPathKind, string> = {
  database: 'Edit the connection and choose the file with Browse…',
  key: 'Edit the connection or server and choose the key with Browse…',
  project: 'Choose the folder again (Locate… for a Project, Local folder… for a code run)',
};

/** INVALID_INPUT `notChosen` for a saved path of `kind`, naming the file only. */
const notChosen = (kind: SavedPathKind, name: string) =>
  invalidFile('notChosen', withBrand(`${name} wasn't chosen in {brand}`), HINTS[kind]);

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
   * `notChosen` unless a grant of `kind` has it, and `appData` inside the app's own folders (resolveFile; also for a
   * path the user chose).
   */
  require(kind: SavedPathKind, input: string): Promise<string>;
  /** Once per data folder (the store's seed marker): grants the paths connections and servers hold; returns how many. */
  seed(): Promise<number>;
  /** Drops the grants no saved record holds, chosen UNHELD_GRANT_MS ago or more; returns how many. Touches no disk. */
  sweep(): number;
}

export function createSavedPathGrants(deps: {
  store: AppStore;
  paths: CorePaths;
  now?: () => Date;
  home?: string;
}): SavedPathGrants {
  const grants = deps.store.savedPathGrants;
  const now = deps.now ?? (() => new Date());
  const home = deps.home ?? homedir();

  /** Grants `kind` for the absolute `input` as it resolves now; its real path, or null when it was skipped. */
  async function record(kind: SavedPathKind, input: string, remote?: RemoteAllowed): Promise<string | null> {
    const chosen = await chosenPathOf(input, remote);
    if (chosen === null) return null;
    grants.put({ kind, ...chosen, chosen: path.resolve(input), chosenAt: now().toISOString() });
    return chosen.path;
  }

  return {
    async grant(kind, paths) {
      for (const input of paths) await record(kind, input);
    },
    async require(kind, input) {
      const expanded = expandHome(input, home);
      if (expanded === null) throw notChosen(kind, path.basename(input));
      const fitting = grants.all().filter((grant) => grant.kind === kind && couldMatch(expanded, [grant]));
      if (fitting.length === 0) throw notChosen(kind, path.basename(expanded));
      const { path: resolved, real } = await resolveFile(expanded, deps.paths, remoteAllowed(fitting));
      if ((await matchChosen(real, grants.named(kind, path.basename(real)))) === null)
        throw notChosen(kind, path.basename(resolved));
      return real;
    },
    async seed() {
      if (!grants.takeSeedMarker()) return 0;
      const added = new Set<string>();
      for (const { kind, path: held } of savedPaths(deps.store)) {
        // Projects are trusted from the store, and code folder tabs are window state: those ask again (plan §2.9).
        if (kind === 'project') continue;
        // A network path needs a pick: the seed reaches no host, also through a link on the way (remote: never).
        const expanded = expandHome(held, home);
        if (expanded === null || remoteLocation(expanded) !== null) continue;
        const real = await record(kind, expanded, () => false);
        if (real !== null) added.add(`${kind}:${real}`);
      }
      return added.size;
    },
    sweep() {
      // Held as text, after `~` expansion: nothing on the disk is touched at start.
      const held = new Set(
        savedPaths(deps.store).flatMap(({ kind, path: text }) => {
          const expanded = expandHome(text, home);
          return expanded === null ? [] : [`${kind}:${expanded}`];
        }),
      );
      const since = now().getTime() - UNHELD_GRANT_MS;
      let dropped = 0;
      for (const grant of grants.all()) {
        if (Date.parse(grant.chosenAt) > since) continue;
        if (held.has(`${grant.kind}:${grant.chosen}`) || held.has(`${grant.kind}:${grant.path}`)) continue;
        grants.remove(grant.kind, grant.path);
        dropped++;
      }
      return dropped;
    },
  };
}
