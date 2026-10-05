import type { SavedQuery, SavedQueryFolder } from '@suite/contracts';

import type { AppStore } from '../types';
import { byOrder, fromJson, toJson, type RepoContext } from './context';

export function createSavedQueriesRepo({ db, open }: RepoContext): AppStore['savedQueries'] {
  const queries = db.prepare<[], { data: string }>('SELECT data FROM saved_queries');
  const folders = db.prepare<[], { data: string }>('SELECT data FROM saved_query_folders');
  const getQuery = db.prepare<[string], { data: string }>('SELECT data FROM saved_queries WHERE id = ?');
  const getFolder = db.prepare<[string], { data: string }>(
    'SELECT data FROM saved_query_folders WHERE id = ?',
  );
  const upsertQuery = db.prepare<[string, string]>(
    'INSERT INTO saved_queries (id, data) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data',
  );
  const upsertFolder = db.prepare<[string, string]>(
    'INSERT INTO saved_query_folders (id, data) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data',
  );
  const removeQuery = db.prepare<[string]>('DELETE FROM saved_queries WHERE id = ?');
  const removeFolder = db.prepare<[string]>('DELETE FROM saved_query_folders WHERE id = ?');
  const moveQueries = db.prepare<[string | null, string]>(
    `UPDATE saved_queries SET data = json_set(data, '$.folderId', ?) WHERE data ->> '$.folderId' = ?`,
  );
  const moveFolders = db.prepare<[string | null, string]>(
    `UPDATE saved_query_folders SET data = json_set(data, '$.parentId', ?) WHERE data ->> '$.parentId' = ?`,
  );

  const deleteFolder = db.transaction((id: string) => {
    const row = getFolder.get(id);
    if (!row) return;
    const { parentId } = fromJson<SavedQueryFolder>(row.data);
    removeFolder.run(id);
    moveQueries.run(parentId, id);
    moveFolders.run(parentId, id);
  });
  const move = db.transaction((items: { id: string; folderId: string | null; order: number }[]) => {
    for (const { id, folderId, order } of items) {
      const row = getQuery.get(id);
      if (row) upsertQuery.run(id, toJson({ ...fromJson<SavedQuery>(row.data), folderId, order }));
    }
  });

  return {
    list() {
      open();
      return {
        queries: queries
          .all()
          .map((row) => fromJson<SavedQuery>(row.data))
          .sort(byOrder),
        folders: folders
          .all()
          .map((row) => fromJson<SavedQueryFolder>(row.data))
          .sort(byOrder),
      };
    },
    save(query) {
      open();
      upsertQuery.run(query.id, toJson(query));
      return fromJson<SavedQuery>(toJson(query));
    },
    delete(id) {
      open();
      removeQuery.run(id);
    },
    saveFolder(folder) {
      open();
      upsertFolder.run(folder.id, toJson(folder));
      return fromJson<SavedQueryFolder>(toJson(folder));
    },
    deleteFolder(id) {
      open();
      deleteFolder(id);
    },
    move(items) {
      open();
      move(items);
    },
  };
}
