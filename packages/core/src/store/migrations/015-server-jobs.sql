-- Deploy Phase 2 plan §2 choice 8 and §3.1: this machine's Server change jobs, for the Server page's Activity, failed
-- tails and re-attach. A job belongs to its Server's history from every Project, so it goes with the Server and keeps
-- the Project it was for (project_id, a plain id: the Project may be one this machine no longer has). steps_json is the
-- job's ServerJobStep list; change_set_json the change set it applied, without the Let's Encrypt email ({brand} never
-- stores it); error_json its SuiteError; run_dir its run folder on the Server, for re-attach. failed_tail is at most
-- 16 KiB, redacted by the core.
CREATE TABLE server_jobs (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
  server_name TEXT NOT NULL,
  area TEXT NOT NULL CHECK (
    area IN ('site', 'tls', 'php', 'service', 'workers', 'cron', 'firewall', 'keepLive')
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

CREATE INDEX server_jobs_server ON server_jobs (server_id, started_at);
