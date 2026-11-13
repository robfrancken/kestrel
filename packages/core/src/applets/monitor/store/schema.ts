// Monitor applet design §4.12: each watched Server's own monitor.db, at <dataDir>/monitor/<serverId>/ (folder 0700,
// files 0600, WAL, incremental auto-vacuum), so monitoring's writes stay off the app store. Like capture's per-site
// files it has no versioned migrations: Delete local data removes the folder, and the next check starts from empty.
// Times are integers: samples, gaps and error hours in epoch seconds, log lines and error times in epoch milliseconds.
// Everything here is redacted before it is written (§4.5) and bound as parameters, never built into SQL.

export const MONITOR_DB_SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

-- One row per bucket and tier: raw samples (n = 1), then 5-minute, hourly and daily rollups (D7). series is '' for a
-- metric with one series.
CREATE TABLE IF NOT EXISTS samples (
  tier TEXT NOT NULL,
  metric TEXT NOT NULL,
  series TEXT NOT NULL,
  at INTEGER NOT NULL,
  min REAL NOT NULL,
  avg REAL NOT NULL,
  max REAL NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (tier, metric, series, at)
) STRICT, WITHOUT ROWID;

-- A range with no samples and why: drawn as a break, never interpolated (MON-4).
CREATE TABLE IF NOT EXISTS gaps (from_at INTEGER NOT NULL, to_at INTEGER NOT NULL, reason TEXT NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS gaps_to ON gaps (to_at);

-- The latest state of each service, and its state changes (90 days). down_checks counts the checks in a row it wasn't
-- running, for serviceDown.
CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  state TEXT NOT NULL,
  since TEXT,
  restarts INTEGER,
  memory_bytes INTEGER,
  last_result TEXT,
  watched INTEGER NOT NULL,
  log_source_ids TEXT NOT NULL,
  down_checks INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE IF NOT EXISTS service_events (
  service_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  state TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS service_events_at ON service_events (at);

-- Log sources as discovery found them, with where reading reached (the remote reader's own cursor, as JSON).
CREATE TABLE IF NOT EXISTS log_sources (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  origin TEXT NOT NULL,
  label TEXT NOT NULL,
  locator TEXT NOT NULL,
  root INTEGER NOT NULL,
  available INTEGER NOT NULL,
  reason TEXT,
  masked_by TEXT NOT NULL,
  cursor_json TEXT,
  last_read_at INTEGER,
  skipped_bytes INTEGER NOT NULL DEFAULT 0
) STRICT;

-- Stored lines, redacted. bytes is what the line counts toward monitor.logs.maxMiB.
CREATE TABLE IF NOT EXISTS log_entries (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  approx INTEGER NOT NULL,
  source_id TEXT NOT NULL,
  level INTEGER NOT NULL,
  group_key TEXT,
  release TEXT,
  message TEXT NOT NULL,
  detail TEXT,
  bytes INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS log_entries_at ON log_entries (at, id);
CREATE INDEX IF NOT EXISTS log_entries_group ON log_entries (group_key, at) WHERE group_key IS NOT NULL;

-- Trigram tokens: a search is a case-insensitive substring match, whatever the line's punctuation.
CREATE VIRTUAL TABLE IF NOT EXISTS log_entries_fts USING fts5 (
  message,
  detail,
  content = 'log_entries',
  content_rowid = 'id',
  tokenize = 'trigram'
);
CREATE TRIGGER IF NOT EXISTS log_entries_fts_insert AFTER INSERT ON log_entries BEGIN
  INSERT INTO log_entries_fts (rowid, message, detail) VALUES (new.id, new.message, new.detail);
END;
CREATE TRIGGER IF NOT EXISTS log_entries_fts_delete AFTER DELETE ON log_entries BEGIN
  INSERT INTO log_entries_fts (log_entries_fts, rowid, message, detail) VALUES ('delete', old.id, old.message, old.detail);
END;

-- Error groups by fingerprint (§4.5), each with its own redacted sample, kept 90 days after they were last seen.
CREATE TABLE IF NOT EXISTS error_groups (
  key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  level INTEGER NOT NULL,
  title TEXT NOT NULL,
  culprit TEXT,
  count INTEGER NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  status TEXT NOT NULL,
  regressed_at INTEGER,
  first_release TEXT,
  last_release TEXT,
  sample_at INTEGER NOT NULL,
  sample_source TEXT NOT NULL,
  sample_message TEXT NOT NULL,
  sample_detail TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS error_groups_last ON error_groups (last_seen);
CREATE TABLE IF NOT EXISTS error_counts (
  key TEXT NOT NULL,
  hour INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (key, hour)
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS error_counts_hour ON error_counts (hour);

-- Pending updates, with when this computer first saw each one pending (the server records nothing of the kind).
CREATE TABLE IF NOT EXISTS updates_pending (
  name TEXT PRIMARY KEY,
  from_version TEXT NOT NULL,
  to_version TEXT NOT NULL,
  security INTEGER NOT NULL,
  origin TEXT NOT NULL,
  phased INTEGER NOT NULL,
  first_seen INTEGER NOT NULL
) STRICT;

-- The latest of each fact the checks read (the OS, the kernel, access, the rest of the updates read), as JSON.
CREATE TABLE IF NOT EXISTS facts (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
`;
