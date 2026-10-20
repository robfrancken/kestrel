-- Deploy applet design §3.9: this machine's deploy runs, for the Activity list, failed tails and re-attach. The server's
-- metadata folder is the truth for every machine; these rows are local history. A run goes with its Project, and keeps
-- its Server's name once the Server record is gone. steps_json is the run's DeployStep list; migrations_json the
-- migrations its plan showed (SQL text only: bindings are dropped); recipe_json the recipe as the run resolved it, for
-- the next plan's "recipe changed since your last deploy". failed_tail is at most 16 KiB, masked on the server and by
-- the core's redactor.
CREATE TABLE deploy_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  environment_key TEXT NOT NULL,
  server_id TEXT REFERENCES servers (id) ON DELETE SET NULL,
  server_name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('deploy', 'rollback')),
  strategy TEXT NOT NULL CHECK (strategy IN ('releases', 'script')),
  path TEXT NOT NULL,
  branch TEXT,
  ref TEXT,
  sha TEXT,
  commit_subject TEXT,
  release_id TEXT,
  previous_release_id TEXT,
  state TEXT NOT NULL CHECK (
    state IN ('preparing', 'awaitingApproval', 'running', 'succeeded', 'failed', 'cancelled', 'discarded', 'detached')
  ),
  live INTEGER NOT NULL DEFAULT 0 CHECK (live IN (0, 1)),
  reverted_to TEXT,
  approval_id TEXT,
  plan_hash TEXT,
  steps_json TEXT NOT NULL,
  migrations_json TEXT,
  recipe_json TEXT NOT NULL,
  failed_step TEXT,
  failed_tail TEXT,
  error_code TEXT,
  error_message TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
) STRICT;

CREATE INDEX deploy_runs_environment ON deploy_runs (project_id, environment_key, started_at);
