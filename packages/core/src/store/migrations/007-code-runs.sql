-- Query-lens design §6.1: each scratchpad's stored runs. Personal scratchpads by id, shared ones by Project and file
-- name; a run goes with its scratchpad or its Project (ON DELETE CASCADE). seq is the storage order, so clock changes
-- never reorder runs (§6.6). summary is the CodeRunSummary JSON; snapshot is the deflated JSON of the redacted events
-- ({ events, snapshotTruncated }) and snapshot_bytes its stored size, for the total budget.
CREATE TABLE code_runs (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  scratchpad_id TEXT REFERENCES code_scratchpads (id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects (id) ON DELETE CASCADE,
  shared_file_name TEXT,
  summary TEXT NOT NULL,
  code TEXT NOT NULL,
  snapshot BLOB NOT NULL,
  snapshot_bytes INTEGER NOT NULL,
  CHECK ((scratchpad_id IS NULL) <> (project_id IS NULL)),
  CHECK ((project_id IS NULL) = (shared_file_name IS NULL))
) STRICT;

CREATE INDEX code_runs_personal ON code_runs (scratchpad_id, seq);
CREATE INDEX code_runs_shared ON code_runs (project_id, shared_file_name, seq);
