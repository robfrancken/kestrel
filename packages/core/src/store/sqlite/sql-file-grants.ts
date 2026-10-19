import path from 'node:path';

import type { AppStore, SqlFileGrant } from '../types';
import type { RepoContext } from './context';

interface Row {
  path: string;
  folder_id: string | null;
  opened_at: string;
}

const toGrant = (row: Row): SqlFileGrant => ({
  path: row.path,
  folderId: row.folder_id,
  openedAt: row.opened_at,
});

/** ROB-89: the SQL files the user chose, by real path. */
export function createSqlFileGrantsRepo({ db, open }: RepoContext): AppStore['sqlFileGrants'] {
  const named = db.prepare<[string], Row>(
    'SELECT path, folder_id, opened_at FROM sql_file_grants WHERE name = ? ORDER BY path',
  );
  const put = db.prepare<[string, string, string | null, string]>(
    `INSERT INTO sql_file_grants (path, name, folder_id, opened_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (path) DO UPDATE SET folder_id = excluded.folder_id, opened_at = excluded.opened_at`,
  );
  const prune = db.prepare<[string]>('DELETE FROM sql_file_grants WHERE opened_at < ?');
  const all = db.prepare<[], { path: string }>('SELECT path FROM sql_file_grants');
  const remove = db.prepare<[string]>('DELETE FROM sql_file_grants WHERE path = ?');

  return {
    named(name) {
      open();
      return named.all(name).map(toGrant);
    },
    put(grant) {
      open();
      put.run(grant.path, path.basename(grant.path), grant.folderId, grant.openedAt);
    },
    prune(before) {
      open();
      return prune.run(before).changes;
    },
    retain(keep) {
      open();
      const kept = new Set(keep);
      db.transaction(() => {
        for (const row of all.all()) if (!kept.has(row.path)) remove.run(row.path);
      })();
    },
  };
}
