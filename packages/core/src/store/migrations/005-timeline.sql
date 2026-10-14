-- Suite principles §6 and §7: the local Project timeline and the in-app notification list. Never transmitted.

-- seq orders the timeline: newest-first paging walks it backwards. actor and data are JSON.
CREATE TABLE timeline_events (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  environment_key TEXT,
  applet TEXT NOT NULL,
  kind TEXT NOT NULL,
  outcome TEXT,
  summary TEXT NOT NULL,
  target_ref TEXT,
  actor TEXT NOT NULL,
  rung TEXT,
  rung_source TEXT,
  at TEXT NOT NULL,
  link TEXT,
  data TEXT NOT NULL
) STRICT;

CREATE INDEX timeline_events_project ON timeline_events (project_id, seq);

-- data: the notification without id, at and read
CREATE TABLE notifications (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  data TEXT NOT NULL,
  read INTEGER NOT NULL,
  at TEXT NOT NULL
) STRICT;
