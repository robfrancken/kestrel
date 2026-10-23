-- Deploy WP 15.8 (review of #309): the release gates a run's approval went on, as its timeline entries record them
-- (DeployTimelineGate[], an unmet required gate with the override's reason), so a run that re-attaches after a restart
-- still records them when it finishes. NULL for a run with none, and for every run stored before this migration.
ALTER TABLE deploy_runs ADD COLUMN gates_json TEXT;
