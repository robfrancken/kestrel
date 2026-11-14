import type { AppStore, ServerStoreSecretKey } from '../types';
import type { RepoContext } from './context';

// Ciphertext only (spec 01 §4.7), keyed by (serverId, ServerSecretKey). Rows cascade with their Server.

export function createServerSecretsRepo({ db, open }: RepoContext): AppStore['serverSecrets'] {
  const get = db.prepare<[string, string], { ciphertext: string; backend: string }>(
    'SELECT ciphertext, backend FROM server_secrets WHERE server_id = ? AND key = ?',
  );
  const upsert = db.prepare<[string, string, string, string]>(
    `INSERT INTO server_secrets (server_id, key, ciphertext, backend) VALUES (?, ?, ?, ?)
     ON CONFLICT (server_id, key) DO UPDATE SET ciphertext = excluded.ciphertext, backend = excluded.backend`,
  );
  const remove = db.prepare<[string, string]>('DELETE FROM server_secrets WHERE server_id = ? AND key = ?');
  const removeAll = db.prepare<[string]>('DELETE FROM server_secrets WHERE server_id = ?');
  // substr, not LIKE: a prefix's `_` is a character, never a wildcard.
  const keys = db.prepare<[string, string, string], { key: string }>(
    'SELECT key FROM server_secrets WHERE server_id = ? AND substr(key, 1, length(?)) = ? ORDER BY key',
  );

  return {
    get(serverId, key) {
      open();
      const row = get.get(serverId, key);
      return row ? { ciphertext: row.ciphertext, backend: row.backend } : null;
    },
    set(serverId, key, value) {
      open();
      if (value === null) remove.run(serverId, key);
      else upsert.run(serverId, key, value.ciphertext, value.backend);
    },
    keys(serverId, prefix) {
      open();
      return keys.all(serverId, prefix, prefix).map((row) => row.key as ServerStoreSecretKey);
    },
    removeAll(serverId) {
      open();
      removeAll.run(serverId);
    },
  };
}
