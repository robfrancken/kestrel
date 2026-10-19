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
-- because the renderer can write any uiState key. The row stays until the seed has granted every path, then the core
-- deletes it; a seed cut short runs again at the next start. Only the core reads or deletes it; no RPC method does.
CREATE TABLE saved_path_seed (pending INTEGER PRIMARY KEY) STRICT;
INSERT INTO saved_path_seed VALUES (1);

-- The pre-connect approvals become program approvals: transfer tools, PHP and the editor command store their
-- approval hashes here too. Existing hashes stay.
ALTER TABLE pre_connect_approvals RENAME TO program_approvals;
