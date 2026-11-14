-- Monitor applet design §4.12 (WP 16.5): the watched Servers and their alerts. Small and read at start-up, so they live
-- in the app store; each watched Server's samples, logs and error groups live in its own monitor.db instead.
--
-- monitor_servers: one row per watched Server record, gone with its Server. `watching` 0 keeps the prefs (pinned
-- units, sources turned off, added file sources, rule switches, the login record) for a later Watch. prefs_json holds
-- names, paths the user typed and booleans, never a secret or a server's output.
CREATE TABLE monitor_servers (
  server_id TEXT PRIMARY KEY REFERENCES servers (id) ON DELETE CASCADE,
  watching INTEGER NOT NULL DEFAULT 1,
  added_at TEXT NOT NULL,
  muted_until TEXT,
  prefs_json TEXT NOT NULL DEFAULT '{}'
) STRICT;

-- monitor_alerts: keyed by (server, rule, subject); subject_key is '' for a server-wide rule. At most one alert per key
-- is not resolved; a condition that returns after it resolved opens a new one. title and body are built from facts
-- (names, versions, counts), never a log line. data_json (≤ 4 KiB) holds the names and counts escalation compares.
CREATE TABLE monitor_alerts (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL REFERENCES monitor_servers (server_id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL,
  subject_key TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL,
  state TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  resolved_at TEXT,
  notified_at TEXT,
  snoozed_until TEXT,
  sent_by_watcher TEXT,
  data_json TEXT NOT NULL DEFAULT '{}'
) STRICT;
CREATE UNIQUE INDEX monitor_alerts_live ON monitor_alerts (server_id, rule_id, subject_key) WHERE state != 'resolved';
CREATE INDEX monitor_alerts_opened ON monitor_alerts (opened_at, id);
CREATE INDEX monitor_alerts_resolved ON monitor_alerts (resolved_at) WHERE state = 'resolved';
