-- Deploy Phase 2 plan §3.7 (WP 15.9b): a run on several Servers. servers_json is the run's DeployRunServer legs, the
-- migrate Server's first, NULL for a run on one Server (every run stored before this migration); server_count is how
-- many Servers the run deploys to, and partial says some Servers switched and one failed after its switch. A leg keeps
-- its Server's id once the Server is gone: the core reads it as null then, as it does the run's own server_id.
ALTER TABLE deploy_runs ADD COLUMN servers_json TEXT;
ALTER TABLE deploy_runs ADD COLUMN server_count INTEGER NOT NULL DEFAULT 1 CHECK (server_count >= 1);
ALTER TABLE deploy_runs ADD COLUMN partial INTEGER NOT NULL DEFAULT 0 CHECK (partial IN (0, 1));

-- deploy.runs.recent: the newest runs across Projects, for Home.
CREATE INDEX deploy_runs_started ON deploy_runs (started_at);
