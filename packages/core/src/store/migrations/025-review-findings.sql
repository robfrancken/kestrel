-- WP 14.14a (REVIEW-26): findings. A finding is a bug report filed from one step of a session, with its own copy of
-- the step's evidence: the site's records of the step's requests (redacted by capture before the core saw them) and
-- the step's database diff, as JSON in bundle, so capture's and snapshots' retention never take it. Findings go with
-- their session, move with it when it is superseded (Update, Start over), and keep their record when the screenshot
-- or the capture goes. diff_id finds a finding's diff once snapshots forgot it (a restart). bytes (the finding's
-- JSON) count toward the evidence total.
CREATE TABLE review_findings (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES review_sessions (id) ON DELETE CASCADE,
  step_id TEXT NOT NULL,
  evidence_id TEXT REFERENCES review_evidence (id) ON DELETE SET NULL,
  capture_id TEXT REFERENCES review_captures (id) ON DELETE SET NULL,
  commit_sha TEXT NOT NULL,
  diff_id TEXT,
  bundle TEXT NOT NULL,
  posted TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX review_findings_session ON review_findings (session_id, created_at);
CREATE INDEX review_findings_diff ON review_findings (diff_id) WHERE diff_id IS NOT NULL;
