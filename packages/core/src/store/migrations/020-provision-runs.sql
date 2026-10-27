-- Deploy Phase 3 plan §3.3: this machine's provisioning runs, for the Server page's provisioning history, re-attach and
-- resume. A run belongs to its Server, so it goes with it, as the Server's jobs do, and keeps the Project environment
-- its plan was for (project_id, a plain id: the Project may be one this machine no longer has). profile_json is the
-- ProvisionProfile (names and public keys only); plan_json what the approval bound: its context, rung, the Server's
-- address, user and tag as planned, and each change set's request with SHA-256 of its operations, never a file's
-- text; modules_json each module's state and job ids; error_json its SuiteError.
CREATE TABLE provision_runs (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
  server_name TEXT NOT NULL,
  project_id TEXT,
  environment_key TEXT,
  state TEXT NOT NULL CHECK (
    state IN ('running', 'waitingGuard', 'succeeded', 'failed', 'cancelled', 'detached')
  ),
  current_module TEXT,
  failed_module TEXT,
  profile_json TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  modules_json TEXT NOT NULL,
  hash TEXT NOT NULL,
  approval_id TEXT NOT NULL,
  error_json TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
) STRICT;

CREATE INDEX provision_runs_server ON provision_runs (server_id, started_at);

-- A provisioning step's job is a server job of the `provision` area. SQLite can't change a CHECK, so server_jobs is made
-- again with every row, in the order they were first put (its lists order by rowid after the start time).
CREATE TABLE server_jobs_new (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
  server_name TEXT NOT NULL,
  area TEXT NOT NULL CHECK (
    area IN ('site', 'tls', 'php', 'service', 'workers', 'cron', 'firewall', 'keepLive', 'provision')
  ),
  action TEXT NOT NULL CHECK (
    action IN ('apply', 'remove', 'issue', 'install', 'cliDefault', 'start', 'stop', 'restart', 'enable', 'disable')
  ),
  project_id TEXT,
  environment_key TEXT,
  state TEXT NOT NULL CHECK (
    state IN ('running', 'waitingGuard', 'succeeded', 'failed', 'reverted', 'cancelled', 'detached')
  ),
  reverted INTEGER NOT NULL DEFAULT 0 CHECK (reverted IN (0, 1)),
  failed_step TEXT,
  steps_json TEXT NOT NULL,
  change_set_json TEXT NOT NULL,
  error_json TEXT,
  failed_tail TEXT,
  guard_deadline TEXT,
  run_dir TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT
) STRICT;

INSERT INTO server_jobs_new (
  id, server_id, server_name, area, action, project_id, environment_key, state, reverted, failed_step, steps_json,
  change_set_json, error_json, failed_tail, guard_deadline, run_dir, started_at, finished_at
)
SELECT
  id, server_id, server_name, area, action, project_id, environment_key, state, reverted, failed_step, steps_json,
  change_set_json, error_json, failed_tail, guard_deadline, run_dir, started_at, finished_at
FROM server_jobs ORDER BY rowid;

DROP TABLE server_jobs;
ALTER TABLE server_jobs_new RENAME TO server_jobs;
CREATE INDEX server_jobs_server ON server_jobs (server_id, started_at);
