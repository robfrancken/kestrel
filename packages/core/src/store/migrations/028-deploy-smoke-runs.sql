-- Deploy Phase 4 plan §3.1.2 (DEPLOY-38): a deploy's smoke runs, the last 10 per environment (Q4). A run belongs to
-- its deploy run and goes with it. checks_json is each check's SmokeCheckResult: a count, a number or a boolean, a
-- value's type, an error's code and an exception's class, never a row's text or a message (the reviews of the plan
-- and of #394).
CREATE TABLE deploy_smoke_runs (
  id TEXT PRIMARY KEY,
  deploy_id TEXT NOT NULL REFERENCES deploy_runs (id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  environment_key TEXT NOT NULL,
  trigger TEXT NOT NULL CHECK (trigger IN ('user', 'afterDeploy')),
  state TEXT NOT NULL CHECK (state IN ('running', 'passed', 'failed', 'error')),
  passed INTEGER NOT NULL,
  failed INTEGER NOT NULL,
  errors INTEGER NOT NULL,
  skipped INTEGER NOT NULL,
  checks_json TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT
) STRICT;

CREATE INDEX deploy_smoke_runs_environment ON deploy_smoke_runs (project_id, environment_key, started_at);
