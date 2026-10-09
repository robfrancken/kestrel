-- Classifier cases (sqlite).
-- @case: PRAGMA table_info(users)
PRAGMA table_info(users)
-- @case: PRAGMA foreign_keys = ON
PRAGMA foreign_keys = ON
-- @case: PRAGMA query_only = OFF
PRAGMA query_only = OFF
-- @case: VACUUM
VACUUM
