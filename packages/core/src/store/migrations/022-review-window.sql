-- Review Phase 3 plan §3.1.7 (WP 14.15): the review window's records. A capture is a step's console and network since
-- the last one, redacted and capped by the core (query values elided, secret-looking text replaced, never a header but
-- content-type, never a body), with the screenshot taken with it (evidence_id). Captures go with their session, move
-- with its evidence when it is superseded (Update, Start over), and keep their record when the screenshot goes. bytes
-- (the console and network JSON) count toward the evidence total. A remembered host is one the tester allowed for every
-- review window of a repository; owner and name are kept lowercase, as GitHub compares them.
CREATE TABLE review_captures (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES review_sessions (id) ON DELETE CASCADE,
  step_id TEXT NOT NULL,
  evidence_id TEXT REFERENCES review_evidence (id) ON DELETE SET NULL,
  commit_sha TEXT NOT NULL,
  url TEXT NOT NULL,
  console TEXT NOT NULL,
  network TEXT NOT NULL,
  console_count INTEGER NOT NULL CHECK (console_count >= 0),
  error_count INTEGER NOT NULL CHECK (error_count >= 0),
  request_count INTEGER NOT NULL CHECK (request_count >= 0),
  failed_count INTEGER NOT NULL CHECK (failed_count >= 0),
  dropped_console INTEGER NOT NULL CHECK (dropped_console >= 0),
  dropped_network INTEGER NOT NULL CHECK (dropped_network >= 0),
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX review_captures_session ON review_captures (session_id, created_at);

CREATE TABLE review_browse_hosts (
  repo_host TEXT NOT NULL,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
  created_at TEXT NOT NULL,
  PRIMARY KEY (repo_host, owner, name, host, port)
) STRICT;
