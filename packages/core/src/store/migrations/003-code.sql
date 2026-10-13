-- Run-code design §4: personal scratchpads. A Project's scratchpad is also a code/scratchpad link; removing the
-- Project makes it global (the store reports environment_key as null once project_id is).
CREATE TABLE code_scratchpads (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
  environment_key TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX code_scratchpads_project ON code_scratchpads (project_id, updated_at);
