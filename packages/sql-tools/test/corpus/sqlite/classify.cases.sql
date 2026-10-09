-- Classifier cases (sqlite).
-- @case: PRAGMA table_info(users)
PRAGMA table_info(users)
-- @case: PRAGMA foreign_keys = ON
PRAGMA foreign_keys = ON
-- @case: PRAGMA query_only = OFF
PRAGMA query_only = OFF
-- @case: VACUUM
VACUUM
-- @case: PRAGMA main.table_info(users)
PRAGMA main.table_info(users)
-- @case: PRAGMA foreign_keys
PRAGMA foreign_keys
-- @case: PRAGMA integrity_check
PRAGMA integrity_check
-- @case: PRAGMA journal_mode = WAL
PRAGMA journal_mode = WAL
-- @case: PRAGMA user_version = 5
PRAGMA user_version = 5
-- @case: PRAGMA writable_schema = ON
PRAGMA writable_schema = ON
-- @case: PRAGMA foreign_keys = OFF
PRAGMA foreign_keys = OFF
-- @case: PRAGMA query_only = 0
PRAGMA query_only = 0
-- @case: PRAGMA query_only(false)
PRAGMA query_only(false)
-- @case: PRAGMA query_only = ON
PRAGMA query_only = ON
-- @case: PRAGMA cache_size(1000)
PRAGMA cache_size(1000)
-- @case: PRAGMA optimize
PRAGMA optimize
-- @case: PRAGMA incremental_vacuum(10)
PRAGMA incremental_vacuum(10)
-- @case: PRAGMA wal_checkpoint(TRUNCATE)
PRAGMA wal_checkpoint(TRUNCATE)
-- @case: PRAGMA frobnicate
PRAGMA frobnicate
-- @case: BEGIN IMMEDIATE
BEGIN IMMEDIATE
-- @case: END TRANSACTION
END TRANSACTION
-- @case: ATTACH DATABASE 'x.db' AS x
ATTACH DATABASE 'x.db' AS x
-- @case: DETACH x
DETACH x
-- @case: VACUUM INTO 'backup.db'
VACUUM INTO 'backup.db'
-- @case: ANALYZE
ANALYZE
-- @case: REINDEX
REINDEX
-- @case: INSERT OR REPLACE INTO t VALUES (1)
INSERT OR REPLACE INTO t VALUES (1)
-- @case: UPDATE OR IGNORE t SET a = 1
UPDATE OR IGNORE t SET a = 1
-- @case: DELETE FROM t RETURNING *
DELETE FROM t RETURNING *
-- @case: CREATE TRIGGER tr AFTER INSERT ON a BEGIN DELETE FROM x; END
CREATE TRIGGER tr AFTER INSERT ON a BEGIN DELETE FROM x; END
-- @case: DROP TRIGGER tr
DROP TRIGGER tr
-- @case: ALTER TABLE t DROP COLUMN c
ALTER TABLE t DROP COLUMN c
-- @case: ALTER TABLE t RENAME TO u
ALTER TABLE t RENAME TO u
-- @case: SELECT load_extension('x')
SELECT load_extension('x')
-- @case: VALUES (1)
VALUES (1)
-- @case: EXPLAIN QUERY PLAN DELETE FROM t
EXPLAIN QUERY PLAN DELETE FROM t
-- @case: WITH x AS (SELECT 1) DELETE FROM t WHERE id IN x
WITH x AS (SELECT 1) DELETE FROM t WHERE id IN x
-- @case: SELECT * INTO t2 FROM t
SELECT * INTO t2 FROM t
-- @case: PRAGMA user_version
PRAGMA user_version
-- @case: PRAGMA
PRAGMA
-- @case: BEGIN EXCLUSIVE TRANSACTION
BEGIN EXCLUSIVE TRANSACTION
