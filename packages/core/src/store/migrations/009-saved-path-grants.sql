-- ROB-121: the database files, keys and project folders the user chose in main's native dialogs (or that a saved
-- connection or project held before this version). Choosing one grants it; the core checks a saved path against
-- these rows before it reads or runs it. One row per kind and real path: the file's name (for lookups), the path as
-- picked (for the check that does no disk access, and for the sweep), its folder's identity (device and inode, so
-- another path to the same folder matches) and when it was chosen. Only the core writes it: main's grants over the
-- parent port, the one-time seed and the sweep. No RPC method writes it.
CREATE TABLE saved_path_grants (
  kind TEXT NOT NULL, -- database | key | project
  path TEXT NOT NULL, -- real path when chosen (links resolved)
  name TEXT NOT NULL, -- basename(path), for lookups
  chosen TEXT NOT NULL, -- the absolute path as picked (path.resolve), for the no-I/O text check and the sweep
  folder_id TEXT, -- identity of path's folder (files/identity.ts)
  chosen_at TEXT NOT NULL,
  PRIMARY KEY (kind, path)
) STRICT;
CREATE INDEX saved_path_grants_name ON saved_path_grants (kind, name);

-- A marker for the one-time seed that grants the paths existing users already saved. It lives here, not in uiState,
-- because the renderer can write any uiState key. Before the core serves its first call, it copies the paths the seed
-- grants into saved_path_seed_pending and deletes this row, in one transaction. Only the core reads or deletes it; no
-- RPC method does.
CREATE TABLE saved_path_seed (pending INTEGER PRIMARY KEY) STRICT;
INSERT INTO saved_path_seed VALUES (1);

-- ROB-121 (the security review of #115): the seed's list, fixed before the first call is served, so a path a renderer
-- saves while the seed runs never joins it. One row per kind and path as the saved record held it (`~` and all); the
-- seed removes a row once it is granted, or once it never can be (a network, relative or unresolvable path). A seed
-- cut short resumes these rows at the next start, never the records as they are then. Only the core writes it; no RPC
-- method does.
CREATE TABLE saved_path_seed_pending (
  kind TEXT NOT NULL, -- database | key
  path TEXT NOT NULL, -- as the saved record held it
  PRIMARY KEY (kind, path)
) STRICT;

-- The pre-connect approvals become program approvals: transfer tools, PHP and the editor command store their
-- approval hashes here too. Existing hashes stay.
ALTER TABLE pre_connect_approvals RENAME TO program_approvals;
