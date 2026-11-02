-- WP 5.19 plan §3.4.1: the child processes the core started and must not outlive (cloud tunnels' tools, external
-- driver hosts), so the next start can kill what a killed core left running. program and started_at are the identity
-- the OS reported for the pid once it ran: the pid is killed only while it is still that process.
CREATE TABLE tracked_processes (
  kind TEXT NOT NULL,
  owner TEXT NOT NULL,
  pid INTEGER NOT NULL,
  program TEXT NOT NULL,
  started_at TEXT NOT NULL,
  PRIMARY KEY (owner, pid)
) STRICT;
