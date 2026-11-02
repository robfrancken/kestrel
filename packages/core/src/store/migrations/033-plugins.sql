-- WP 5.2 plan §3.11: the plugin manager. plugin_installs records each installed driver version: one with no record never
-- runs. key_id is the key that signed the list it came from, publisher is JSON PluginPublisher (both null for a file),
-- claims is JSON PluginClaims. plugin_registry_cache holds the last good signed list as fetched (the index and its
-- signature); its sequence is the high-water mark and ignores url, so a mirror can't replay an older list, and a
-- revoked or unknown key_id drops the row, mark and all (briefs/plugin-manager-plan.md change 2).
CREATE TABLE plugin_installs (
  driver_id TEXT NOT NULL,
  version TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL,
  archive_sha256 TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('registry', 'file')),
  key_id TEXT,
  publisher TEXT,
  claims TEXT NOT NULL,
  installed_at TEXT NOT NULL,
  PRIMARY KEY (driver_id, version)
) STRICT;

CREATE TABLE plugin_registry_cache (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  url TEXT NOT NULL,
  registry_bytes BLOB NOT NULL,
  key_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence BETWEEN 1 AND 2147483648),
  fetched_at TEXT NOT NULL
) STRICT;
