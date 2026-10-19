import path from 'node:path';

import type { CorePaths } from '../services';
import { invalidFile } from './errors';
import { chosenPathOf, couldMatch, matchChosen, remoteAllowed, type ChosenPath } from './grants';
import { requireAbsolute, resolveFile } from './paths';

// ROB-99: the transfer and import/export methods (transfer.*, results.saveCell, connections.exportFile, .importFile,
// .external.read, themes.import, egress.export, timeline.export) touch only what the user chose in one of main's
// dialogs with `grant`: an open dialog's files to read, a save dialog's path to write (also before the file exists), a
// directory dialog's folder to export several tables into. Grants come over the parent port (server/ports.ts), never
// from a renderer, and match as SQL file grants do (grants.ts): the real path when chosen, or the same name in the same
// folder by identity, so a link changed later can't widen one. Unlike those they live in the core's memory only, for an
// hour from the choice: no transfer or import/export dialog restores a path, and a new core starts with none. Before
// any check touches the disk, the text of the path must fit a grant of that kind (couldMatch; review of #102), and a
// link on its way may lead into a remote location only where a grant of that kind is (re-check of #106 (ROB-121)).
//
// A grant also covers the files the core derives from a chosen one, never the renderer: an export's and a backup's
// `.part` temp file beside the target, CSV import's `<file>.errors.csv`, and what the importers read beside a chosen
// file: DBeaver's credentials-config.json, TablePlus's ConnectionGroups.<ext> and a Beekeeper database's `<file>-wal`.

/** ROB-121: `import` is a file the core parses into connections (connections.importFile, .external.read). */
export type PathGrantKind = 'read' | 'import' | 'write' | 'folder';

/** How long a grant lasts from the choice: the CSV wizard's previews and a retry after a failed job fit in it. */
export const PATH_GRANT_MS = 60 * 60 * 1000;
/** The most grants the core keeps; choosing more drops the oldest. */
export const PATH_GRANTS_MAX = 1000;

export interface PathGrants {
  /** Main's: the user chose these. Paths that aren't absolute or can't be resolved are skipped. */
  grant(kind: PathGrantKind, paths: readonly string[]): Promise<void>;
  /**
   * The real path of `input`, for the method to use: INVALID_INPUT `appData` inside the app's own folders (resolveFile;
   * also for a path the user chose), then `notChosen` unless a grant of `kind` from the last hour has it.
   */
  require(input: string, kind: PathGrantKind): Promise<string>;
}

interface PathGrant extends ChosenPath {
  kind: PathGrantKind;
  /** The path main chose it by (path.resolve'd), for the text check. */
  chosen: string;
  at: number;
}

/** INVALID_INPUT `notChosen` for a path of the transfer and import/export methods. */
const notChosen = (name: string) =>
  invalidFile('notChosen', `${name} wasn't chosen in a file dialog`, 'Choose it again in the file dialog.');

export function createPathGrants(deps: { paths: CorePaths; now?: () => Date }): PathGrants {
  const now = (): number => (deps.now?.() ?? new Date()).getTime();
  // Oldest first: a path chosen again moves to the end.
  const grants = new Map<string, PathGrant>();

  return {
    async grant(kind, paths) {
      for (const input of paths) {
        const chosen = await chosenPathOf(input);
        if (chosen === null) continue;
        const key = `${kind}:${chosen.path}`;
        grants.delete(key);
        grants.set(key, { ...chosen, kind, chosen: path.resolve(input), at: now() });
        const oldest = grants.keys().next();
        if (grants.size > PATH_GRANTS_MAX && oldest.done !== true) grants.delete(oldest.value);
      }
    },
    async require(input, kind) {
      requireAbsolute(input);
      const since = now() - PATH_GRANT_MS;
      for (const [key, grant] of grants) if (grant.at <= since) grants.delete(key);
      const live = [...grants.values()].filter((grant) => grant.kind === kind);
      if (!couldMatch(input, live)) throw notChosen(path.basename(input));
      const { path: resolved, real } = await resolveFile(input, deps.paths, remoteAllowed(live));
      const name = path.basename(real);
      const named = live.filter((grant) => path.basename(grant.path) === name);
      if ((await matchChosen(real, named)) === null) throw notChosen(path.basename(resolved));
      return real;
    },
  };
}
