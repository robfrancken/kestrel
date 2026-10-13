import type { Server, ServerDraft } from '@suite/contracts';

import { notFound } from '../errors';
import type { AppStore } from '../types';
import { fromJson, toJson, type RepoContext } from './context';

// Suite integration design §3.5. data is the Server without its id; secrets live in server_secrets.

const toServer = (row: { id: string; data: string }): Server => ({
  id: row.id,
  ...fromJson<ServerDraft>(row.data),
});

export function createServersRepo({ db, open, now, newId }: RepoContext): AppStore['servers'] {
  const all = db.prepare<[], { id: string; data: string }>('SELECT id, data FROM servers');
  const get = db.prepare<[string], { id: string; data: string }>('SELECT id, data FROM servers WHERE id = ?');
  const insert = db.prepare<[string, string, string]>(
    'INSERT INTO servers (id, data, created_at) VALUES (?, ?, ?)',
  );
  const update = db.prepare<[string, string]>('UPDATE servers SET data = ? WHERE id = ?');
  const remove = db.prepare<[string]>('DELETE FROM servers WHERE id = ?');

  return {
    list() {
      open();
      return all
        .all()
        .map(toServer)
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    get(id) {
      open();
      const row = get.get(id);
      return row ? toServer(row) : null;
    },
    insert(draft) {
      open();
      const id = newId();
      insert.run(id, toJson(draft), now());
      return toServer({ id, data: toJson(draft) });
    },
    update(id, draft) {
      open();
      if (update.run(toJson(draft), id).changes === 0) throw notFound('Server', id);
      return toServer({ id, data: toJson(draft) });
    },
    remove(id) {
      open();
      remove.run(id);
    },
  };
}
