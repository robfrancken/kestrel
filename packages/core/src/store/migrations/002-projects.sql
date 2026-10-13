-- Suite integration design §3: Projects, their links and shared Servers. Link targets aren't foreign keys: each
-- applet's service removes the links to targets it deletes, and the core sweeps dangling ones at start-up.

-- data: { name, color, environments (the local copy), detected, lastGoodFile }
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  root_path TEXT NOT NULL UNIQUE,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE project_links (
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  environment_key TEXT NOT NULL,
  applet TEXT NOT NULL,
  kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, environment_key, applet, kind, target_id)
) STRICT;

CREATE INDEX project_links_target ON project_links (applet, kind, target_id);

-- data: the Server without its id
CREATE TABLE servers (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

-- Ciphertext only, like secrets; that table's foreign key points at connections, so Servers get their own.
CREATE TABLE server_secrets (
  server_id TEXT NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  backend TEXT NOT NULL,
  PRIMARY KEY (server_id, key)
) STRICT;
