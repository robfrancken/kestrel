-- Classifier cases (postgres).
-- @case: SELECT * FROM users
SELECT * FROM users
-- @case: -- leading comment /* and another */ select 1
  -- leading comment
 /* and another */ select 1
-- @case: (SELECT 1) UNION (SELECT 2)
(SELECT 1) UNION (SELECT 2)
-- @case: VALUES (1), (2)
VALUES (1), (2)
-- @case: EXPLAIN SELECT 1
EXPLAIN SELECT 1
-- @case: EXPLAIN DELETE FROM t
EXPLAIN DELETE FROM t
-- @case: EXPLAIN ANALYZE DELETE FROM t
EXPLAIN ANALYZE DELETE FROM t
-- @case: WITH x AS (SELECT 1) SELECT * FROM x
WITH x AS (SELECT 1) SELECT * FROM x
-- @case: WITH gone AS (DELETE FROM t WHERE a = 1 RETURNING *) SELECT * FROM gone
WITH gone AS (DELETE FROM t WHERE a = 1 RETURNING *) SELECT * FROM gone
-- @case: SET search_path TO app
SET search_path TO app
-- @case: SET default_transaction_read_only = off
SET default_transaction_read_only = off
-- @case: SET default_transaction_read_only TO 'false'
SET default_transaction_read_only TO 'false'
-- @case: SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE
SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE
-- @case: BEGIN
BEGIN
-- @case: COMMIT
COMMIT
-- @case: ROLLBACK TO SAVEPOINT a
ROLLBACK TO SAVEPOINT a
-- @case: CREATE TABLE t (a int)
CREATE TABLE t (a int)
-- @case: ALTER TABLE t ADD COLUMN b int
ALTER TABLE t ADD COLUMN b int
-- @case: ALTER TABLE t DROP COLUMN b
ALTER TABLE t DROP COLUMN b
-- @case: DROP TABLE t
DROP TABLE t
-- @case: TRUNCATE t
TRUNCATE t
-- @case: GRANT SELECT ON t TO bob
GRANT SELECT ON t TO bob
-- @case: INSERT INTO t VALUES (1)
INSERT INTO t VALUES (1)
-- @case: INSERT INTO t VALUES (1) RETURNING id
INSERT INTO t VALUES (1) RETURNING id
-- @case: UPDATE t SET a = 1 WHERE id = 2
UPDATE t SET a = 1 WHERE id = 2
-- @case: UPDATE t SET a = 1
UPDATE t SET a = 1
-- @case: UPDATE t SET a = (SELECT max(x) FROM s WHERE s.k = 1)
UPDATE t SET a = (SELECT max(x) FROM s WHERE s.k = 1)
-- @case: DELETE FROM t WHERE id = 2
DELETE FROM t WHERE id = 2
-- @case: DELETE FROM t
DELETE FROM t
-- @case: DELETE FROM t -- WHERE id = 1
DELETE FROM t -- WHERE id = 1
-- @case: WITH g AS (DELETE FROM t RETURNING *) SELECT * FROM g
WITH g AS (DELETE FROM t RETURNING *) SELECT * FROM g
-- @case: WITH recent AS (SELECT id FROM t) DELETE FROM t
WITH recent AS (SELECT id FROM t) DELETE FROM t
-- @case: WITH recent AS (SELECT id FROM t) UPDATE t SET flag = true WHERE id IN (SELECT id FROM recent)
WITH recent AS (SELECT id FROM t) UPDATE t SET flag = true WHERE id IN (SELECT id FROM recent)
-- @case: COPY t FROM '/tmp/t.csv'
COPY t FROM '/tmp/t.csv'
-- @case: CALL refresh_all()
CALL refresh_all()
-- @case: DO $$ BEGIN END $$
DO $$ BEGIN END $$
-- @case: SELECT * INTO backup FROM t
SELECT * INTO backup FROM t
-- @case: frobnicate the database
frobnicate the database
-- @case: select * from users
select * from users
-- @case: SELECT 1 UNION SELECT 2
SELECT 1 UNION SELECT 2
-- @case: SELECT * FROM t WHERE a = 'DELETE FROM x'
SELECT * FROM t WHERE a = 'DELETE FROM x'
-- @case: SELECT * FROM t FOR UPDATE
SELECT * FROM t FOR UPDATE
-- @case: SELECT * FROM t FOR SHARE
SELECT * FROM t FOR SHARE
-- @case: SELECT * FROM t FOR NO KEY UPDATE SKIP LOCKED
SELECT * FROM t FOR NO KEY UPDATE SKIP LOCKED
-- @case: TABLE users
TABLE users
-- @case: SHOW search_path
SHOW search_path
-- @case: EXPLAIN VERBOSE SELECT 1
EXPLAIN VERBOSE SELECT 1
-- @case: EXPLAIN (ANALYZE false) DELETE FROM t
EXPLAIN (ANALYZE false) DELETE FROM t
-- @case: EXPLAIN (ANALYZE off, COSTS) UPDATE t SET a = 1
EXPLAIN (ANALYZE off, COSTS) UPDATE t SET a = 1
-- @case: EXPLAIN ANALYZE SELECT 1
EXPLAIN ANALYZE SELECT 1
-- @case: EXPLAIN (ANALYZE, BUFFERS) UPDATE t SET a = 1 WHERE id = 1
EXPLAIN (ANALYZE, BUFFERS) UPDATE t SET a = 1 WHERE id = 1
-- @case: EXPLAIN (ANALYZE true) INSERT INTO t VALUES (1)
EXPLAIN (ANALYZE true) INSERT INTO t VALUES (1)
-- @case: EXPLAIN ANALYSE INSERT INTO t VALUES (1)
EXPLAIN ANALYSE INSERT INTO t VALUES (1)
-- @case: EXPLAIN ANALYZE VERBOSE DELETE FROM t WHERE true
EXPLAIN ANALYZE VERBOSE DELETE FROM t WHERE true
-- @case: EXPLAIN ANALYZE CREATE TABLE x AS SELECT 1
EXPLAIN ANALYZE CREATE TABLE x AS SELECT 1
-- @case: EXPLAIN ANALYZE EXECUTE q(1)
EXPLAIN ANALYZE EXECUTE q(1)
-- @case: EXPLAIN
EXPLAIN
-- @case: WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 5) SELECT * FROM r
WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 5) SELECT * FROM r
-- @case: WITH a AS (SELECT 1), b AS (SELECT 2) SELECT * FROM a, b
WITH a AS (SELECT 1), b AS (SELECT 2) SELECT * FROM a, b
-- @case: WITH x AS MATERIALIZED (SELECT 1) SELECT * FROM x
WITH x AS MATERIALIZED (SELECT 1) SELECT * FROM x
-- @case: WITH x AS NOT MATERIALIZED (VALUES (1)) SELECT * FROM x
WITH x AS NOT MATERIALIZED (VALUES (1)) SELECT * FROM x
-- @case: WITH u AS (UPDATE t SET a = 1 RETURNING *) SELECT * FROM u
WITH u AS (UPDATE t SET a = 1 RETURNING *) SELECT * FROM u
-- @case: WITH i AS (INSERT INTO log VALUES (1) RETURNING id) SELECT id FROM i
WITH i AS (INSERT INTO log VALUES (1) RETURNING id) SELECT id FROM i
-- @case: WITH a AS (SELECT 1), d AS (DELETE FROM t WHERE id IN (SELECT * FROM a)) SELECT 1
WITH a AS (SELECT 1), d AS (DELETE FROM t WHERE id IN (SELECT * FROM a)) SELECT 1
-- @case: WITH a AS (SELECT 1), d AS (DELETE FROM t) SELECT 1
WITH a AS (SELECT 1), d AS (DELETE FROM t) SELECT 1
-- @case: WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x
WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x
-- @case: WITH x AS (SELECT 1) SELECT * INTO new_t FROM x
WITH x AS (SELECT 1) SELECT * INTO new_t FROM x
-- @case: WITH x AS (SELECT 1) DELETE FROM t WHERE 1=1 RETURNING *
WITH x AS (SELECT 1) DELETE FROM t WHERE 1=1 RETURNING *
-- @case: WITH x AS (frobnicate) SELECT 1
WITH x AS (frobnicate) SELECT 1
-- @case: WITH x AS (SELECT 1)
WITH x AS (SELECT 1)
-- @case: WITH x (SELECT 1) SELECT 1
WITH x (SELECT 1) SELECT 1
-- @case: WITH x AS (SELECT 1) SELECT * FROM x FOR UPDATE
WITH x AS (SELECT 1) SELECT * FROM x FOR UPDATE
-- @case: SELECT * INTO TEMP t2 FROM t
SELECT * INTO TEMP t2 FROM t
-- @case: SELECT * INTO UNLOGGED TABLE t2 FROM t
SELECT * INTO UNLOGGED TABLE t2 FROM t
-- @case: SELECT nextval('s')
SELECT nextval('s')
-- @case: SELECT pg_catalog.setval('s', 5)
SELECT pg_catalog.setval('s', 5)
-- @case: SELECT pg_terminate_backend(123)
SELECT pg_terminate_backend(123)
-- @case: SELECT lo_unlink(1)
SELECT lo_unlink(1)
-- @case: SELECT * FROM dblink_exec('db', 'DELETE FROM t')
SELECT * FROM dblink_exec('db', 'DELETE FROM t')
-- @case: SELECT nextval_count FROM stats
SELECT nextval_count FROM stats
-- @case: SELECT set_config('search_path', '', false)
SELECT set_config('search_path', '', false)
-- @case: SELECT pg_catalog.set_config('default_transaction_read_only', 'off', false)
SELECT pg_catalog.set_config('default_transaction_read_only', 'off', false)
-- @case: INSERT INTO t VALUES (1) ON CONFLICT (id) DO UPDATE SET a = 1
INSERT INTO t VALUES (1) ON CONFLICT (id) DO UPDATE SET a = 1
-- @case: MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE
MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE
-- @case: UPDATE t SET a = 1 WHERE true
UPDATE t SET a = 1 WHERE true
-- @case: UPDATE t SET a = 1 WHERE 1=1
UPDATE t SET a = 1 WHERE 1=1
-- @case: UPDATE t SET a = 1 WHERE (1 = 1)
UPDATE t SET a = 1 WHERE (1 = 1)
-- @case: UPDATE t SET a = 1 WHERE id = 3 OR 1 = 1
UPDATE t SET a = 1 WHERE id = 3 OR 1 = 1
-- @case: UPDATE t SET a = 1 WHERE true AND 2 = 2
UPDATE t SET a = 1 WHERE true AND 2 = 2
-- @case: UPDATE t SET a = 1 WHERE true AND id = 3
UPDATE t SET a = 1 WHERE true AND id = 3
-- @case: UPDATE t SET a = 1 WHERE 1 = 2
UPDATE t SET a = 1 WHERE 1 = 2
-- @case: UPDATE t SET a = 1 WHERE 'x' = 'x'
UPDATE t SET a = 1 WHERE 'x' = 'x'
-- @case: UPDATE t SET a = 1 FROM s WHERE t.id = s.id
UPDATE t SET a = 1 FROM s WHERE t.id = s.id
-- @case: UPDATE t SET a = 1 RETURNING *
UPDATE t SET a = 1 RETURNING *
-- @case: DELETE FROM t WHERE id = 1 RETURNING *
DELETE FROM t WHERE id = 1 RETURNING *
-- @case: DELETE FROM ONLY t
DELETE FROM ONLY t
-- @case: DELETE FROM t WHERE TRUE
DELETE FROM t WHERE TRUE
-- @case: DELETE FROM t USING s WHERE t.id = s.id
DELETE FROM t USING s WHERE t.id = s.id
-- @case: COPY t FROM STDIN
COPY t FROM STDIN
-- @case: COPY t FROM PROGRAM 'cat x'
COPY t FROM PROGRAM 'cat x'
-- @case: COPY t TO STDOUT
COPY t TO STDOUT
-- @case: COPY (SELECT 1) TO STDOUT WITH CSV
COPY (SELECT 1) TO STDOUT WITH CSV
-- @case: COPY t TO '/tmp/t.csv'
COPY t TO '/tmp/t.csv'
-- @case: COPY t TO PROGRAM 'gzip > x'
COPY t TO PROGRAM 'gzip > x'
-- @case: VACUUM FULL t
VACUUM FULL t
-- @case: ANALYZE t
ANALYZE t
-- @case: REINDEX TABLE t
REINDEX TABLE t
-- @case: CLUSTER t USING i
CLUSTER t USING i
-- @case: REFRESH MATERIALIZED VIEW CONCURRENTLY v
REFRESH MATERIALIZED VIEW CONCURRENTLY v
-- @case: LOCK TABLE t IN ACCESS EXCLUSIVE MODE
LOCK TABLE t IN ACCESS EXCLUSIVE MODE
-- @case: CREATE INDEX i ON t (a)
CREATE INDEX i ON t (a)
-- @case: CREATE OR REPLACE VIEW v AS SELECT 1
CREATE OR REPLACE VIEW v AS SELECT 1
-- @case: CREATE TABLE t2 AS SELECT * FROM t
CREATE TABLE t2 AS SELECT * FROM t
-- @case: DROP INDEX CONCURRENTLY i
DROP INDEX CONCURRENTLY i
-- @case: DROP SCHEMA s CASCADE
DROP SCHEMA s CASCADE
-- @case: DROP OWNED BY bob
DROP OWNED BY bob
-- @case: ALTER TABLE t ALTER COLUMN a DROP DEFAULT
ALTER TABLE t ALTER COLUMN a DROP DEFAULT
-- @case: ALTER TABLE t DROP CONSTRAINT c
ALTER TABLE t DROP CONSTRAINT c
-- @case: ALTER TABLE t RENAME COLUMN a TO b
ALTER TABLE t RENAME COLUMN a TO b
-- @case: TRUNCATE ONLY t RESTART IDENTITY
TRUNCATE ONLY t RESTART IDENTITY
-- @case: TRUNCATE TABLE a, b CASCADE
TRUNCATE TABLE a, b CASCADE
-- @case: COMMENT ON TABLE t IS 'x; DROP TABLE y'
COMMENT ON TABLE t IS 'x; DROP TABLE y'
-- @case: REVOKE ALL ON t FROM bob
REVOKE ALL ON t FROM bob
-- @case: ALTER DATABASE d SET default_transaction_read_only = off
ALTER DATABASE d SET default_transaction_read_only = off
-- @case: ALTER ROLE bob SET default_transaction_read_only TO false
ALTER ROLE bob SET default_transaction_read_only TO false
-- @case: ALTER SYSTEM SET default_transaction_read_only = off
ALTER SYSTEM SET default_transaction_read_only = off
-- @case: ALTER ROLE bob SET search_path = app
ALTER ROLE bob SET search_path = app
-- @case: RESET default_transaction_read_only
RESET default_transaction_read_only
-- @case: RESET ALL
RESET ALL
-- @case: RESET search_path
RESET search_path
-- @case: SET LOCAL transaction_read_only = off
SET LOCAL transaction_read_only = off
-- @case: SET TRANSACTION READ WRITE
SET TRANSACTION READ WRITE
-- @case: SET TRANSACTION READ ONLY
SET TRANSACTION READ ONLY
-- @case: SET default_transaction_read_only = DEFAULT
SET default_transaction_read_only = DEFAULT
-- @case: SET default_transaction_read_only = on
SET default_transaction_read_only = on
-- @case: SET default_transaction_read_only = 'no'
SET default_transaction_read_only = 'no'
-- @case: SET SESSION AUTHORIZATION bob
SET SESSION AUTHORIZATION bob
-- @case: SET ROLE admin
SET ROLE admin
-- @case: BEGIN READ WRITE
BEGIN READ WRITE
-- @case: BEGIN ISOLATION LEVEL SERIALIZABLE, READ ONLY
BEGIN ISOLATION LEVEL SERIALIZABLE, READ ONLY
-- @case: START TRANSACTION ISOLATION LEVEL REPEATABLE READ
START TRANSACTION ISOLATION LEVEL REPEATABLE READ
-- @case: ABORT
ABORT
-- @case: END
END
-- @case: COMMIT PREPARED 'x'
COMMIT PREPARED 'x'
-- @case: PREPARE TRANSACTION 'x'
PREPARE TRANSACTION 'x'
-- @case: RELEASE SAVEPOINT a
RELEASE SAVEPOINT a
-- @case: SAVEPOINT a
SAVEPOINT a
-- @case: EXECUTE stmt(1)
EXECUTE stmt(1)
-- @case: PREPARE q AS DELETE FROM t
PREPARE q AS DELETE FROM t
-- @case: NOTIFY ch
NOTIFY ch
-- @case: CHECKPOINT
CHECKPOINT
-- @case: \set x 1
\set x 1
-- @case: (DELETE FROM t)
(DELETE FROM t)
-- @case: WITH x AS () SELECT 1
WITH x AS () SELECT 1
-- @case: WITH x AS (SELECT 1
WITH x AS (SELECT 1
-- @case: WITH 1 AS (SELECT 1) SELECT 1
WITH 1 AS (SELECT 1) SELECT 1
-- @case: WITH x AS SELECT 1
WITH x AS SELECT 1
-- @case: WITH x AS (SELECT set_config('a.b', 'c', false)) SELECT * FROM x
WITH x AS (SELECT set_config('a.b', 'c', false)) SELECT * FROM x
-- @case: EXPLAIN (ANALYSE) DELETE FROM t WHERE id = 1
EXPLAIN (ANALYSE) DELETE FROM t WHERE id = 1
-- @case: EXPLAIN (ANALYZE
EXPLAIN (ANALYZE
-- @case: SELECT a INTO
SELECT a INTO
-- @case: PRAGMA foo
PRAGMA foo
-- @case: ((1))
((1))
-- @case: (
(
-- @case: RESET
RESET
-- @case: (SELECT 1 AS a INTO TEMP newt)
(SELECT 1 AS a INTO TEMP newt)
-- @case: VALUES (set_config('default_transaction_read_only', 'off', false))
VALUES (set_config('default_transaction_read_only', 'off', false))
-- @case: VALUES (nextval('s'))
VALUES (nextval('s'))
-- @case: SELECT "nextval"('s')
SELECT "nextval"('s')
-- @case: SELECT "set_config"('default_transaction_read_only', 'off', false)
SELECT "set_config"('default_transaction_read_only', 'off', false)
-- @case: SELECT set_config('a', 'b', false), nextval('s')
SELECT set_config('a', 'b', false), nextval('s')
-- @case: SELECT set_config(E'default_transaction_read_only', 'off', false)
SELECT set_config(E'default_transaction_read_only', 'off', false)
-- @case: SELECT lowrite(0, 'x')
SELECT lowrite(0, 'x')
-- @case: SET default_transaction_read_only = f
SET default_transaction_read_only = f
-- @case: SET default_transaction_read_only = of
SET default_transaction_read_only = of
-- @case: SET default_transaction_read_only = o
SET default_transaction_read_only = o
-- @case: DELETE FROM t WHERE NOT FALSE
DELETE FROM t WHERE NOT FALSE
-- @case: UPDATE t SET a = 1 WHERE id = id
UPDATE t SET a = 1 WHERE id = id
-- @case: BEGIN NOT DEFERRABLE
BEGIN NOT DEFERRABLE
-- @case: SELECT set_config($$default_transaction_read_only$$, 'off', false)
SELECT set_config($$default_transaction_read_only$$, 'off', false)
-- @case: SELECT set_config('a', 'b', false), set_config('default_transaction_read_only', 'off', false)
SELECT set_config('a', 'b', false), set_config('default_transaction_read_only', 'off', false)
-- @case: SELECT set_config('default_transaction_read_only', 'off', false), set_config('a', 'b', false)
SELECT set_config('default_transaction_read_only', 'off', false), set_config('a', 'b', false)
-- @case: DELETE FROM t WHERE NOT 0
DELETE FROM t WHERE NOT 0
-- @case: BEGIN foo
BEGIN foo
-- @case: Unicode-escaped pg_terminate_backend
SELECT U&"\0070g_terminate_backend"(pid) FROM pg_stat_activity
-- @case: Unicode-escaped pg_read_file
SELECT U&"\0070g_read_file"('/etc/passwd')
-- @case: Unicode-escaped dblink_exec
SELECT u&"\0064blink_exec"('host=evil','DELETE FROM t')
-- @case: UESCAPE
SELECT U&"!0070g_read_file" UESCAPE '!' ('/etc/passwd')
-- @case: Unicode-escaped string
SELECT U&'\0041' AS a
-- @case: a trigger that runs a function
CREATE TRIGGER tr AFTER INSERT ON t FOR EACH ROW EXECUTE FUNCTION f()
-- @case: a trigger with WHEN that runs a function
CREATE TRIGGER tr AFTER UPDATE ON t FOR EACH ROW WHEN (OLD.a IS DISTINCT FROM NEW.a) EXECUTE FUNCTION f()
-- @case: a WHERE of 2 > 1 OR a column
UPDATE t SET a = 1 WHERE id = 4 OR 2 > 1
