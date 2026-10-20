-- Local sites design §4.4: personal site records. What the folder says (kind, docroot, processes) is detected again
-- on every read, so a row keeps only the user's choices: the name and slug, the PHP setting, and per detected process
-- its switch and preferred port (`processes`, JSON). `branch` (JSON) is Phase 2's run-branch checkout. Removing a
-- Project keeps its sites (the store reports environment_key as null once project_id is).
CREATE TABLE sites (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  root_path TEXT NOT NULL,
  project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
  environment_key TEXT,
  php_setting TEXT NOT NULL,
  processes TEXT NOT NULL,
  branch TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX sites_project ON sites (project_id);

-- §5.3: the processes the core started and still runs, so the next core can re-adopt them (or stop them, after a quit
-- that didn't finish) and never kills a pid whose identity (program and start time) no longer matches.
CREATE TABLE site_processes (
  site_id TEXT NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  process_key TEXT NOT NULL,
  pid INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  program TEXT NOT NULL,
  port INTEGER,
  log_path TEXT NOT NULL,
  stop_requested INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, process_key)
) STRICT;
