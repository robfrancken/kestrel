-- Review Phase 3 plan §3.2.1 and §3.2.3 (PR 9): a session's mode (whose steps it kept), how many of its checklist's
-- steps the mode left out (then a sign-off posts no check), and an exploratory session's charter and timer as the JSON
-- { charter, minutes, runningSince, elapsedMs } (null for a checklist session). A session written before is a QA
-- checklist session with nothing left out.
ALTER TABLE review_sessions ADD COLUMN mode TEXT NOT NULL DEFAULT 'qa' CHECK (mode IN ('qa', 'design', 'product'));
ALTER TABLE review_sessions ADD COLUMN left_out INTEGER NOT NULL DEFAULT 0 CHECK (left_out >= 0);
ALTER TABLE review_sessions ADD COLUMN explore TEXT;

-- An exploratory session's notes: they go with their session, move to the session that supersedes it, and lose the
-- screenshot they point at when it is deleted. elapsed_ms is the session's timer when the note was taken.
CREATE TABLE review_notes (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES review_sessions (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('bug', 'question', 'idea', 'note')),
  text TEXT NOT NULL,
  evidence_id TEXT REFERENCES review_evidence (id) ON DELETE SET NULL,
  at TEXT NOT NULL,
  elapsed_ms INTEGER NOT NULL CHECK (elapsed_ms >= 0)
) STRICT;

CREATE INDEX review_notes_session ON review_notes (session_id, at);
