-- Classifier cases (mariadb).
-- @case: DELETE FROM t RETURNING id
DELETE FROM t RETURNING id
-- @case: INSERT INTO t VALUES (1) RETURNING id
INSERT INTO t VALUES (1) RETURNING id
-- @case: /*M!100100 SET @x = 1 */
/*M!100100 SET @x = 1 */
-- @case: SHOW TABLES
SHOW TABLES
-- @case: SELECT * FROM t INTO OUTFILE '/tmp/x'
SELECT * FROM t INTO OUTFILE '/tmp/x'
-- @case: TRUNCATE t
TRUNCATE t
-- @case: SET GLOBAL read_only = 0
SET GLOBAL read_only = 0
-- @case: EXPLAIN t
EXPLAIN t
-- @case: ANALYZE DELETE FROM t
ANALYZE DELETE FROM t
-- @case: ANALYZE TABLE t
ANALYZE TABLE t
-- @case: ANALYZE SELECT * FROM t
ANALYZE SELECT * FROM t
