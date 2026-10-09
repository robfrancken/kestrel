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
