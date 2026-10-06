import type { SecretKey } from '@suite/contracts';

import type { AppStore } from '../types';
import type { RepoContext } from './context';

// Ciphertext only (spec 01 §4.7), keyed by (connectionId, SecretKey). Rows cascade with their connection.

export function createSecretsRepo({ db, open }: RepoContext): AppStore['secrets'] {
  const get = db.prepare<[string, string], { ciphertext: string; backend: string }>(
    'SELECT ciphertext, backend FROM secrets WHERE connection_id = ? AND key = ?',
  );
  const upsert = db.prepare<[string, string, string, string]>(
    `INSERT INTO secrets (connection_id, key, ciphertext, backend) VALUES (?, ?, ?, ?)
     ON CONFLICT (connection_id, key) DO UPDATE SET ciphertext = excluded.ciphertext, backend = excluded.backend`,
  );
  const remove = db.prepare<[string, string]>('DELETE FROM secrets WHERE connection_id = ? AND key = ?');
  const keys = db.prepare<[string], { key: string }>(
    'SELECT key FROM secrets WHERE connection_id = ? ORDER BY key',
  );
  const removeAll = db.prepare<[string]>('DELETE FROM secrets WHERE connection_id = ?');
  const copy = db.prepare<[string, string]>(
    `INSERT INTO secrets (connection_id, key, ciphertext, backend)
     SELECT ?, key, ciphertext, backend FROM secrets WHERE connection_id = ?
     ON CONFLICT (connection_id, key) DO UPDATE SET ciphertext = excluded.ciphertext, backend = excluded.backend`,
  );

  return {
    get(connectionId, key) {
      open();
      const row = get.get(connectionId, key);
      return row ? { ciphertext: row.ciphertext, backend: row.backend } : null;
    },
    set(connectionId, key, value) {
      open();
      if (value === null) remove.run(connectionId, key);
      else upsert.run(connectionId, key, value.ciphertext, value.backend);
    },
    keys(connectionId) {
      open();
      return keys.all(connectionId).map((row) => row.key as SecretKey);
    },
    deleteAll(connectionId) {
      open();
      removeAll.run(connectionId);
    },
    copy(fromConnectionId, toConnectionId) {
      open();
      copy.run(toConnectionId, fromConnectionId);
    },
  };
}
