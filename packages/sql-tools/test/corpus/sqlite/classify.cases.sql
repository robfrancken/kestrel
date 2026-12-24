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
-- @case: REPLACE INTO deletes the row it conflicts with
REPLACE INTO p (id, email) VALUES (1, 'a-new')
-- @case: INSERT OR REPLACE with a column list
INSERT OR REPLACE INTO customers (id, email, name) VALUES (2, 'grace@x.com', 'Replaced')
-- @case: UPDATE OR REPLACE with a WHERE
UPDATE OR REPLACE t SET email = 'x' WHERE id = 1
-- @case: UPDATE OR REPLACE without a WHERE
UPDATE OR REPLACE t SET a = 1
-- @case: INSERT OR IGNORE deletes nothing
INSERT OR IGNORE INTO t VALUES (1)
-- @case: REPLACE after a CTE
WITH x AS (SELECT 1) REPLACE INTO t SELECT * FROM x
-- @case: a WHERE of two numbers compared
DELETE FROM big WHERE 2>1
-- @case: a WHERE of 1 IS 1
DELETE FROM big WHERE 1 IS 1
-- @case: a WHERE of a negative number
DELETE FROM big WHERE -1
-- @case: a WHERE of NULL IS NULL
DELETE FROM t WHERE NULL IS NULL
-- @case: a WHERE of 1 == 1
UPDATE t SET a = 1 WHERE 1 == 1
-- @case: a WHERE of two strings that differ
DELETE FROM t WHERE 'a' <> 'b'
-- @case: a WHERE of literals in a BETWEEN
DELETE FROM t WHERE 2 BETWEEN 1 AND 3
-- @case: a WHERE of a literal in a list
DELETE FROM t WHERE 1 IN (1, 2)
-- @case: a WHERE of NOT and a false comparison
DELETE FROM t WHERE NOT 1 = 0
-- @case: a WHERE of id IS id
DELETE FROM t WHERE id IS id
-- @case: a WHERE of a false comparison
DELETE FROM t WHERE 1 = 0
-- @case: a WHERE of zero
DELETE FROM t WHERE 0
-- @case: a WHERE of NOT TRUE
DELETE FROM t WHERE NOT TRUE
-- @case: a WHERE comparing a column with a negative number
DELETE FROM t WHERE id > -1
-- @case: a WHERE of a column in a BETWEEN
DELETE FROM t WHERE id BETWEEN 1 AND 3
-- @case: a WHERE of a column and an always-true comparison
DELETE FROM t WHERE id = 3 AND 2 > 1
-- @case: PRAGMA writable_schema = 1
PRAGMA writable_schema = 1
-- @case: PRAGMA writable_schema = RESET
PRAGMA writable_schema = RESET
-- @case: PRAGMA main.writable_schema(1)
PRAGMA main.writable_schema(1)
-- @case: PRAGMA writable_schema = OFF
PRAGMA writable_schema = OFF
-- @case: PRAGMA writable_schema = 0
PRAGMA writable_schema = 0
-- @case: PRAGMA writable_schema
PRAGMA writable_schema
-- @case: a trigger with WHEN, on a qualified table
CREATE TEMP TRIGGER IF NOT EXISTS tr AFTER UPDATE OF a ON main.t FOR EACH ROW WHEN new.a > 0 BEGIN DELETE FROM x; END
-- @case: a trigger whose body replaces rows
CREATE TRIGGER tr BEFORE DELETE ON a BEGIN INSERT OR REPLACE INTO log VALUES (old.id); END
-- @case: a trigger whose body updates one row
CREATE TRIGGER tr AFTER INSERT ON a BEGIN UPDATE b SET n = n + 1 WHERE id = new.id; END
-- @case: a trigger whose second statement deletes every row
CREATE TRIGGER tr AFTER INSERT ON a BEGIN SELECT 1; DELETE FROM x; END
