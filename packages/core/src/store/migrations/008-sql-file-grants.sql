-- ROB-89: the SQL files the user chose in main's open or save dialog, or the OS opened with the app. sqlFiles.* touch
-- only these. One row per real path: the file's name (for lookups), its folder's identity (device and inode, so
-- another path to the same folder matches) and when it was last chosen, read or written. Only the core writes it:
-- main's grants over the parent port, and sqlFiles.forget, which only removes.
CREATE TABLE sql_file_grants (
  path TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  folder_id TEXT,
  opened_at TEXT NOT NULL
) STRICT;
CREATE INDEX sql_file_grants_name ON sql_file_grants (name);
