-- WP 5.20 plan §3.8: sync. The target, scopes, secrets mode and sealed passphrase are held here, never in settings, so
-- no import or synced file can point sync somewhere new. sync_entities keeps each entity's base, with the folder's
-- modifiedAt at that base (briefs/sync-plan.md change 7). sync_items is the review list, at most 200 rows.
CREATE TABLE sync_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  kind TEXT NOT NULL CHECK (kind IN ('folder', 'git')),
  path TEXT NOT NULL,
  scopes TEXT NOT NULL,
  secrets TEXT NOT NULL CHECK (secrets IN ('exclude', 'encrypt')),
  machine_id TEXT NOT NULL,
  machine_label TEXT NOT NULL,
  passphrase_ciphertext TEXT,
  passphrase_backend TEXT,
  manifest_pin TEXT,
  replace_pending TEXT,
  last_sync_at TEXT
) STRICT;

CREATE TABLE sync_entities (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  base_hash TEXT,
  base_modified_at TEXT,
  base_ours INTEGER NOT NULL DEFAULT 0,
  local_changed_at TEXT,
  ignored_hash TEXT,
  PRIMARY KEY (kind, id)
) STRICT;

CREATE TABLE sync_items (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('conflict', 'held')),
  kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  data TEXT NOT NULL,
  at TEXT NOT NULL
) STRICT;
CREATE INDEX sync_items_at ON sync_items (at, id);
