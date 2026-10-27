-- Capture and snapshot design §11 (WP 13.19a): this machine's snapshots. A restorable one is a file under
-- <dataDir>/snapshots/ (`file`: a SQLite copy or a dump) or a Postgres template database on the connection's server
-- (`server_name`, {brand}'s own `<db>__snap_<id>` name). `bytes` is NULL while a template copy is being made: a record
-- left so by a crash is how the sweep finds the database to drop. A snapshot outlives its connection's record, so
-- connection_id is a plain id; the sweep and the list drop what no longer has one.
CREATE TABLE snapshots (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('restorable', 'rows')),
  engine TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  database TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('file', 'dump', 'template')),
  file TEXT,
  server_name TEXT,
  label TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('user', 'seeded', 'beforeMigrate', 'step')),
  site_id TEXT,
  bytes INTEGER,
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX snapshots_connection ON snapshots (connection_id, database, created_at);
