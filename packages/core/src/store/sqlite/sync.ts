import type { SyncEntityKind, SyncScope, SyncSecretsMode } from '@suite/contracts';

import {
  SYNC_ITEMS_KEPT,
  type AppStore,
  type SyncConfigRecord,
  type SyncEntityRecord,
  type SyncItemRecord,
} from '../types';
import type { RepoContext } from './context';

// WP 5.20 plan §3.8: sync's one-row configuration, each entity's base and the review list (migration 032).

interface ConfigRow {
  kind: 'folder' | 'git';
  path: string;
  scopes: string;
  secrets: SyncSecretsMode;
  machine_id: string;
  machine_label: string;
  passphrase_ciphertext: string | null;
  passphrase_backend: string | null;
  manifest_pin: string | null;
  replace_pending: string | null;
  last_sync_at: string | null;
}

interface EntityRow {
  kind: SyncEntityKind;
  id: string;
  base_hash: string | null;
  base_modified_at: string | null;
  base_ours: number;
  local_changed_at: string | null;
  ignored_hash: string | null;
}

interface ItemRow {
  id: string;
  type: 'conflict' | 'held';
  kind: SyncEntityKind;
  entity_id: string;
  data: string;
  at: string;
}

const toConfig = (row: ConfigRow): SyncConfigRecord => ({
  kind: row.kind,
  path: row.path,
  scopes: JSON.parse(row.scopes) as SyncScope[],
  secrets: row.secrets,
  machineId: row.machine_id,
  machineLabel: row.machine_label,
  passphraseCiphertext: row.passphrase_ciphertext,
  passphraseBackend: row.passphrase_backend,
  manifestPin: row.manifest_pin,
  replacePending: row.replace_pending,
  lastSyncAt: row.last_sync_at,
});

const toEntity = (row: EntityRow): SyncEntityRecord => ({
  kind: row.kind,
  id: row.id,
  baseHash: row.base_hash,
  baseModifiedAt: row.base_modified_at,
  baseOurs: row.base_ours === 1,
  localChangedAt: row.local_changed_at,
  ignoredHash: row.ignored_hash,
});

const toItem = (row: ItemRow): SyncItemRecord => ({
  id: row.id,
  type: row.type,
  kind: row.kind,
  entityId: row.entity_id,
  data: row.data,
  at: row.at,
});

export function createSyncRepo({ db, open }: RepoContext): AppStore['sync'] {
  const getConfig = db.prepare<[], ConfigRow>('SELECT * FROM sync_config WHERE id = 1');
  const setConfig = db.prepare(
    `INSERT INTO sync_config (id, kind, path, scopes, secrets, machine_id, machine_label, passphrase_ciphertext,
       passphrase_backend, manifest_pin, replace_pending, last_sync_at)
     VALUES (1, @kind, @path, @scopes, @secrets, @machineId, @machineLabel, @passphraseCiphertext,
       @passphraseBackend, @manifestPin, @replacePending, @lastSyncAt)
     ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, path = excluded.path, scopes = excluded.scopes,
       secrets = excluded.secrets, machine_id = excluded.machine_id, machine_label = excluded.machine_label,
       passphrase_ciphertext = excluded.passphrase_ciphertext, passphrase_backend = excluded.passphrase_backend,
       manifest_pin = excluded.manifest_pin, replace_pending = excluded.replace_pending,
       last_sync_at = excluded.last_sync_at`,
  );
  const getEntity = db.prepare<[string, string], EntityRow>(
    'SELECT * FROM sync_entities WHERE kind = ? AND id = ?',
  );
  const allEntities = db.prepare<[], EntityRow>('SELECT * FROM sync_entities ORDER BY kind, id');
  const setEntity = db.prepare(
    `INSERT INTO sync_entities (kind, id, base_hash, base_modified_at, base_ours, local_changed_at, ignored_hash)
     VALUES (@kind, @id, @baseHash, @baseModifiedAt, @baseOurs, @localChangedAt, @ignoredHash)
     ON CONFLICT (kind, id) DO UPDATE SET base_hash = excluded.base_hash,
       base_modified_at = excluded.base_modified_at, base_ours = excluded.base_ours,
       local_changed_at = excluded.local_changed_at, ignored_hash = excluded.ignored_hash`,
  );
  const deleteEntity = db.prepare<[string, string]>('DELETE FROM sync_entities WHERE kind = ? AND id = ?');
  const listItems = db.prepare<[], ItemRow>('SELECT * FROM sync_items ORDER BY at, id');
  const addItem = db.prepare(
    `INSERT INTO sync_items (id, type, kind, entity_id, data, at) VALUES (@id, @type, @kind, @entityId, @data, @at)
     ON CONFLICT (id) DO UPDATE SET type = excluded.type, kind = excluded.kind, entity_id = excluded.entity_id,
       data = excluded.data, at = excluded.at`,
  );
  const trimItems = db.prepare<[number]>(
    'DELETE FROM sync_items WHERE id IN (SELECT id FROM sync_items ORDER BY at DESC, id DESC LIMIT -1 OFFSET ?)',
  );
  const removeItem = db.prepare<[string]>('DELETE FROM sync_items WHERE id = ?');
  const clearConfig = db.prepare('DELETE FROM sync_config');
  const clearEntities = db.prepare('DELETE FROM sync_entities');
  const clearItems = db.prepare('DELETE FROM sync_items');

  const config: AppStore['sync']['config'] = {
    get() {
      open();
      const row = getConfig.get();
      return row ? toConfig(row) : null;
    },
    set(value) {
      open();
      setConfig.run({ ...value, scopes: JSON.stringify(value.scopes) });
    },
    clear() {
      open();
      clearConfig.run();
    },
  };
  const entities: AppStore['sync']['entities'] = {
    get(kind, id) {
      open();
      const row = getEntity.get(kind, id);
      return row ? toEntity(row) : null;
    },
    all() {
      open();
      return allEntities.all().map(toEntity);
    },
    set(entity) {
      open();
      setEntity.run({ ...entity, baseOurs: entity.baseOurs ? 1 : 0 });
    },
    delete(kind, id) {
      open();
      deleteEntity.run(kind, id);
    },
    clear() {
      open();
      clearEntities.run();
    },
  };
  const items: AppStore['sync']['items'] = {
    list() {
      open();
      return listItems.all().map(toItem);
    },
    add: db.transaction((item: SyncItemRecord) => {
      open();
      addItem.run(item);
      trimItems.run(SYNC_ITEMS_KEPT);
    }),
    remove: db.transaction((ids: string[]) => {
      open();
      for (const id of ids) removeItem.run(id);
    }),
    clear() {
      open();
      clearItems.run();
    },
  };
  return {
    config,
    entities,
    items,
    clear: db.transaction(() => {
      config.clear();
      entities.clear();
      items.clear();
    }),
  };
}
