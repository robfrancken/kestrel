-- Classifier cases (mysql).
-- @case: SHOW TABLES
SHOW TABLES
-- @case: DESCRIBE users
DESCRIBE users
-- @case: SET SESSION TRANSACTION READ WRITE
SET SESSION TRANSACTION READ WRITE
-- @case: SET @@session.transaction_read_only = 0
SET @@session.transaction_read_only = 0
-- @case: USE shop
USE shop
-- @case: START TRANSACTION READ WRITE
START TRANSACTION READ WRITE
-- @case: REPLACE INTO t VALUES (1)
REPLACE INTO t VALUES (1)
