-- WP 5.1 PR 6 Step 6 (and WP 5.19 §3.4.1): child processes the core started that could outlive it if it is killed (an
-- external driver that ignores its stdin's end, a cloud tunnel). Each row keeps the identity the process had, so the
-- next start kills a recorded pid only while it is still that program, started at that time. owner names who started
-- it: `driver:<id>`, `cloudTunnel:<connection id>`.
CREATE TABLE tracked_processes (
  owner TEXT NOT NULL,
  pid INTEGER NOT NULL,
  program TEXT NOT NULL,
  started_at TEXT NOT NULL,
  PRIMARY KEY (owner, pid)
) STRICT;
