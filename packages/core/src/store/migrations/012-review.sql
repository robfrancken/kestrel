-- Review design §3.3: the tester's test sessions, a result per step, and each sign-off with what it posts. A pull
-- request has at most one session that isn't superseded (Start over supersedes it). Removing a Project keeps its
-- sessions (the store reports environment_key as null once project_id is). Submissions keep the posted text, the
-- tester's summary and the login it is posted as, so Retry the rest posts the same text, as the same tester, after a
-- restart. closed_at is when the pull request was first seen closed: sessions are pruned 90 days after it.
CREATE TABLE review_sessions (
  id TEXT PRIMARY KEY,
  host TEXT NOT NULL,
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  author TEXT NOT NULL,
  mine INTEGER NOT NULL CHECK (mine IN (0, 1)),
  base_ref TEXT NOT NULL,
  tested_sha TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  checklist TEXT NOT NULL,
  steps TEXT NOT NULL,
  target TEXT NOT NULL,
  environment TEXT NOT NULL,
  project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
  environment_key TEXT,
  state TEXT NOT NULL CHECK (state IN ('open', 'submitted', 'superseded')),
  closed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE UNIQUE INDEX review_sessions_current ON review_sessions (host, owner, repo, number)
  WHERE state <> 'superseded';
CREATE INDEX review_sessions_updated ON review_sessions (updated_at);

CREATE TABLE review_results (
  session_id TEXT NOT NULL REFERENCES review_sessions (id) ON DELETE CASCADE,
  step_id TEXT NOT NULL,
  result TEXT CHECK (result IN ('pass', 'fail', 'blocked', 'na')),
  note TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (session_id, step_id)
) STRICT;

CREATE TABLE review_submissions (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  session_id TEXT NOT NULL REFERENCES review_sessions (id) ON DELETE CASCADE,
  verdict TEXT NOT NULL CHECK (verdict IN ('approve', 'requestChanges', 'comment')),
  sha TEXT NOT NULL,
  review_id TEXT,
  review_url TEXT,
  record_kind TEXT NOT NULL CHECK (record_kind IN ('checkRun', 'status', 'none')),
  record_id TEXT,
  record_url TEXT,
  comment_id TEXT,
  comment_url TEXT,
  state TEXT NOT NULL CHECK (state IN ('posted', 'partial')),
  error TEXT,
  posted TEXT NOT NULL,
  summary TEXT NOT NULL,
  login TEXT NOT NULL,
  at TEXT NOT NULL
) STRICT;

CREATE INDEX review_submissions_session ON review_submissions (session_id, seq);
