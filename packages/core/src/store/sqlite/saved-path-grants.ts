import path from 'node:path';

import type { AppStore, SavedPathGrant, SavedPathKind } from '../types';
import type { RepoContext } from './context';

interface Row {
  kind: SavedPathKind;
  path: string;
  chosen: string;
  folder_id: string | null;
  chosen_at: string;
}

const COLUMNS = 'kind, path, chosen, folder_id, chosen_at';

const toGrant = (row: Row): SavedPathGrant => ({
  kind: row.kind,
  path: row.path,
  chosen: row.chosen,
  folderId: row.folder_id,
  chosenAt: row.chosen_at,
});

/** ROB-121: the database files, keys and project folders the user chose, by kind and real path. */
export function createSavedPathGrantsRepo({ db, open }: RepoContext): AppStore['savedPathGrants'] {
  const named = db.prepare<[string, string], Row>(
    `SELECT ${COLUMNS} FROM saved_path_grants WHERE kind = ? AND name = ? ORDER BY path`,
  );
  const all = db.prepare<[], Row>(`SELECT ${COLUMNS} FROM saved_path_grants ORDER BY kind, path`);
  const put = db.prepare<[string, string, string, string, string | null, string]>(
    `INSERT INTO saved_path_grants (kind, path, name, chosen, folder_id, chosen_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (kind, path) DO UPDATE SET
       name = excluded.name, chosen = excluded.chosen, folder_id = excluded.folder_id, chosen_at = excluded.chosen_at`,
  );
  const remove = db.prepare<[string, string]>('DELETE FROM saved_path_grants WHERE kind = ? AND path = ?');
  const hasMarker = db.prepare<[], { pending: number }>('SELECT pending FROM saved_path_seed LIMIT 1');
  const clearMarker = db.prepare('DELETE FROM saved_path_seed');

  return {
    named(kind, name) {
      open();
      return named.all(kind, name).map(toGrant);
    },
    all() {
      open();
      return all.all().map(toGrant);
    },
    put(grant) {
      open();
      put.run(
        grant.kind,
        grant.path,
        path.basename(grant.path),
        grant.chosen,
        grant.folderId,
        grant.chosenAt,
      );
    },
    remove(kind, file) {
      open();
      remove.run(kind, file);
    },
    hasSeedMarker() {
      open();
      return hasMarker.get() !== undefined;
    },
    clearSeedMarker() {
      open();
      clearMarker.run();
    },
  };
}
