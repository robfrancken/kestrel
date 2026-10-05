import type { ConnectionConfig } from '@suite/contracts';

import type { AppStore } from '../types';
import { byOrder, fromJson, toJson, type RepoContext } from './context';

type StoredConnection = Omit<ConnectionConfig, 'storedSecrets'>;

export function createConnectionsRepo(
  { db, now, open }: RepoContext,
  secrets: AppStore['secrets'],
): AppStore['connections'] {
  const all = db.prepare<[], { data: string }>('SELECT data FROM connections');
  const get = db.prepare<[string], { data: string }>('SELECT data FROM connections WHERE id = ?');
  // An upsert, never INSERT OR REPLACE: replacing the row would cascade-delete its secrets.
  const upsert = db.prepare<[string, string | null, number, string]>(
    `INSERT INTO connections (id, group_id, sort_order, data) VALUES (?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET group_id = excluded.group_id, sort_order = excluded.sort_order, data = excluded.data`,
  );
  const remove = db.prepare<[string]>('DELETE FROM connections WHERE id = ?');
  const secretKeys = db.prepare<[], { connection_id: string; key: string }>(
    'SELECT connection_id, key FROM secrets ORDER BY connection_id, key',
  );

  const read = (id: string): StoredConnection | null => {
    const row = get.get(id);
    return row ? fromJson<StoredConnection>(row.data) : null;
  };
  const write = (config: StoredConnection): void => {
    upsert.run(config.id, config.groupId, config.order, toJson(config));
  };
  const update = (id: string, change: Partial<StoredConnection>): void => {
    const config = read(id);
    if (config) write({ ...config, ...change });
  };
  const moveMany = db.transaction((items: { id: string; groupId: string | null; order: number }[]) => {
    for (const { id, groupId, order } of items) update(id, { groupId, order });
  });

  return {
    list() {
      open();
      const keys = new Map<string, ConnectionConfig['storedSecrets']>();
      for (const { connection_id, key } of secretKeys.all()) {
        const list = keys.get(connection_id) ?? [];
        list.push(key as ConnectionConfig['storedSecrets'][number]);
        keys.set(connection_id, list);
      }
      return all
        .all()
        .map((row) => fromJson<StoredConnection>(row.data))
        .sort(byOrder)
        .map((config) => ({ ...config, storedSecrets: keys.get(config.id) ?? [] }));
    },
    get(id) {
      open();
      const config = read(id);
      return config ? { ...config, storedSecrets: secrets.keys(id) } : null;
    },
    save(config) {
      open();
      // A caller may pass a full ConnectionConfig; storedSecrets is derived, never stored.
      const stored: StoredConnection & { storedSecrets?: unknown } = { ...config };
      delete stored.storedSecrets;
      write(stored);
      return { ...fromJson<StoredConnection>(toJson(stored)), storedSecrets: secrets.keys(config.id) };
    },
    delete(id) {
      open();
      remove.run(id);
    },
    touch(id) {
      open();
      update(id, { lastUsedAt: now() });
    },
    move(items) {
      open();
      moveMany(items);
    },
  };
}
