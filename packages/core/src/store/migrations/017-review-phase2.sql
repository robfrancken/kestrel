-- Review Phase 2 plan §3.1–§3.4: what a session tracks after it starts, and its screenshots.
-- current_base_ref is the pull request's base as last seen (null: not read since the session started, so the base it
-- was tested against); updated_from is the JSON { sessionId, sha, comparison } of the session Update started this one
-- from; the notified_* columns say what the watcher already told the user, so a restart doesn't repeat a
-- notification.
ALTER TABLE review_sessions ADD COLUMN current_base_ref TEXT;
ALTER TABLE review_sessions ADD COLUMN updated_from TEXT;
ALTER TABLE review_sessions ADD COLUMN notified_sha TEXT;
ALTER TABLE review_sessions ADD COLUMN notified_base TEXT;
ALTER TABLE review_sessions ADD COLUMN notified_merged INTEGER NOT NULL DEFAULT 0 CHECK (notified_merged IN (0, 1));

-- A screenshot per row; its file is <dataDir>/review/evidence/<id>.<ext>, named from the id and the detected type,
-- never from the user. Rows go with their session; when a session is superseded (Update, Start over) its rows move
-- to the new one in the same write. commit_sha is the commit the session tested when the screenshot was added.
CREATE TABLE review_evidence (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES review_sessions (id) ON DELETE CASCADE,
  step_id TEXT NOT NULL,
  mime TEXT NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
  bytes INTEGER NOT NULL CHECK (bytes > 0),
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  commit_sha TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX review_evidence_session ON review_evidence (session_id, created_at);
