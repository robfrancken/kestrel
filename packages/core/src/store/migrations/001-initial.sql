-- Version 1 of the app database (spec 01 §4.6). Rows the core only reads and writes whole are kept as JSON in a
-- `data` column, next to the columns that queries filter or sort on.

CREATE TABLE connections (
  id TEXT PRIMARY KEY,
  group_id TEXT,
  sort_order REAL NOT NULL,
  data TEXT NOT NULL
) STRICT;

CREATE TABLE connection_groups (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL
) STRICT;

-- Ciphertext only (01 §4.7). Deleting a connection deletes its secrets.
CREATE TABLE secrets (
  connection_id TEXT NOT NULL REFERENCES connections (id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  backend TEXT NOT NULL,
  PRIMARY KEY (connection_id, key)
) STRICT, WITHOUT ROWID;

CREATE TABLE known_hosts (
  id TEXT PRIMARY KEY,
  host TEXT NOT NULL,
  port INTEGER NOT NULL,
  key_type TEXT NOT NULL,
  fingerprint_sha256 TEXT NOT NULL,
  added_at TEXT NOT NULL
) STRICT;
CREATE INDEX known_hosts_host_port ON known_hosts (host, port);

-- seq is time-ordered (executedAt in ms × 1024 + a counter), so newest-first is rowid order: the FTS index and the
-- table both walk it backwards and stop at the page limit instead of sorting every match.
CREATE TABLE query_history (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  connection_id TEXT NOT NULL,
  connection_name TEXT NOT NULL,
  database TEXT,
  sql TEXT NOT NULL,
  executed_at TEXT NOT NULL,
  duration_ms REAL NOT NULL,
  status TEXT NOT NULL,
  row_count INTEGER,
  rows_affected INTEGER,
  error_message TEXT,
  origin TEXT NOT NULL
) STRICT;
CREATE INDEX query_history_connection ON query_history (connection_id, seq);
CREATE INDEX query_history_status ON query_history (status, seq);

-- Trigram tokens make a search a case-insensitive substring match, whatever the SQL's punctuation.
CREATE VIRTUAL TABLE query_history_fts USING fts5 (
  sql,
  content = 'query_history',
  content_rowid = 'seq',
  tokenize = 'trigram'
);
CREATE TRIGGER query_history_fts_insert AFTER INSERT ON query_history BEGIN
  INSERT INTO query_history_fts (rowid, sql) VALUES (new.seq, new.sql);
END;
CREATE TRIGGER query_history_fts_delete AFTER DELETE ON query_history BEGIN
  INSERT INTO query_history_fts (query_history_fts, rowid, sql) VALUES ('delete', old.seq, old.sql);
END;
CREATE TRIGGER query_history_fts_update AFTER UPDATE OF sql ON query_history BEGIN
  INSERT INTO query_history_fts (query_history_fts, rowid, sql) VALUES ('delete', old.seq, old.sql);
  INSERT INTO query_history_fts (rowid, sql) VALUES (new.seq, new.sql);
END;

CREATE TABLE saved_query_folders (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL
) STRICT;

CREATE TABLE saved_queries (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL
) STRICT;

CREATE TABLE workspaces (
  window_id TEXT PRIMARY KEY,
  data TEXT NOT NULL
) STRICT;

CREATE TABLE drafts (
  tab_id TEXT PRIMARY KEY,
  data TEXT NOT NULL
) STRICT;

-- One row per setting the user changed; missing keys take the schema's default.
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE ui_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;
