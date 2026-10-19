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
  const takeMarker = db.prepare('DELETE FROM saved_path_seed');
  const addPending = db.prepare<[string, string]>(
    'INSERT OR IGNORE INTO saved_path_seed_pending (kind, path) VALUES (?, ?)',
  );
  const pending = db.prepare<[], { kind: SavedPathKind; path: string }>(
    'SELECT kind, path FROM saved_path_seed_pending ORDER BY rowid',
  );
  const removePending = db.prepare<[string, string]>(
    'DELETE FROM saved_path_seed_pending WHERE kind = ? AND path = ?',
  );
  // The marker goes only with the list: a failing entry rolls both back.
  const snapshot = db.transaction((entries: readonly { kind: SavedPathKind; path: string }[]): boolean => {
    if (takeMarker.run().changes === 0) return false;
    for (const { kind, path: file } of entries) addPending.run(kind, file);
    return true;
  });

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
    snapshotSeed(entries) {
      open();
      return snapshot(entries);
    },
    pendingSeed() {
      open();
      return pending.all();
    },
    removePendingSeed(kind, file) {
      open();
      removePending.run(kind, file);
    },
  };
}
