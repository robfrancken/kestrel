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
-- @case: SELECT a INTO @x FROM t
SELECT a INTO @x FROM t
-- @case: SELECT a FROM t INTO @x
SELECT a FROM t INTO @x
-- @case: SELECT a, b INTO @x, @y FROM t
SELECT a, b INTO @x, @y FROM t
-- @case: SELECT * FROM t INTO OUTFILE '/tmp/t.csv'
SELECT * FROM t INTO OUTFILE '/tmp/t.csv'
-- @case: SELECT * INTO DUMPFILE '/tmp/x' FROM t
SELECT * INTO DUMPFILE '/tmp/x' FROM t
-- @case: SELECT a INTO x FROM t
SELECT a INTO x FROM t
-- @case: SELECT * FROM t LOCK IN SHARE MODE
SELECT * FROM t LOCK IN SHARE MODE
-- @case: SELECT * FROM t FOR UPDATE
SELECT * FROM t FOR UPDATE
-- @case: SHOW CREATE TABLE t
SHOW CREATE TABLE t
-- @case: DESC t
DESC t
-- @case: DESCRIBE SELECT 1
DESCRIBE SELECT 1
-- @case: EXPLAIN SELECT 1
EXPLAIN SELECT 1
-- @case: EXPLAIN ANALYZE SELECT * FROM t
EXPLAIN ANALYZE SELECT * FROM t
-- @case: EXPLAIN FORMAT=JSON DELETE FROM t
EXPLAIN FORMAT=JSON DELETE FROM t
-- @case: WITH x AS (SELECT 1) SELECT * FROM x
WITH x AS (SELECT 1) SELECT * FROM x
-- @case: SET NAMES utf8mb4
SET NAMES utf8mb4
-- @case: SET autocommit = 0
SET autocommit = 0
-- @case: SET @a = 1
SET @a = 1
-- @case: SET GLOBAL read_only = OFF
SET GLOBAL read_only = OFF
-- @case: SET GLOBAL super_read_only = 0
SET GLOBAL super_read_only = 0
-- @case: SET GLOBAL read_only = ON
SET GLOBAL read_only = ON
-- @case: SET SESSION transaction_read_only = OFF
SET SESSION transaction_read_only = OFF
-- @case: SET tx_read_only = 0
SET tx_read_only = 0
-- @case: SET TRANSACTION READ WRITE
SET TRANSACTION READ WRITE
-- @case: SET PASSWORD FOR bob = 'x'
SET PASSWORD FOR bob = 'x'
-- @case: START TRANSACTION READ ONLY
START TRANSACTION READ ONLY
-- @case: BEGIN WORK
BEGIN WORK
-- @case: XA START 'x'
XA START 'x'
-- @case: COMMIT AND CHAIN
COMMIT AND CHAIN
-- @case: ROLLBACK WORK
ROLLBACK WORK
-- @case: LOCK TABLES t WRITE
LOCK TABLES t WRITE
-- @case: UNLOCK TABLES
UNLOCK TABLES
-- @case: LOAD DATA INFILE '/tmp/x' INTO TABLE t
LOAD DATA INFILE '/tmp/x' INTO TABLE t
-- @case: LOAD DATA LOCAL INFILE 'x.csv' INTO TABLE t
LOAD DATA LOCAL INFILE 'x.csv' INTO TABLE t
-- @case: LOAD XML INFILE 'x.xml' INTO TABLE t
LOAD XML INFILE 'x.xml' INTO TABLE t
-- @case: INSERT IGNORE INTO t VALUES (1)
INSERT IGNORE INTO t VALUES (1)
-- @case: INSERT INTO t VALUES (1) ON DUPLICATE KEY UPDATE a = 1
INSERT INTO t VALUES (1) ON DUPLICATE KEY UPDATE a = 1
-- @case: UPDATE t SET a = 1 ORDER BY id LIMIT 1
UPDATE t SET a = 1 ORDER BY id LIMIT 1
-- @case: DELETE FROM t LIMIT 10
DELETE FROM t LIMIT 10
-- @case: DELETE FROM t WHERE 1
DELETE FROM t WHERE 1
-- @case: DELETE FROM t WHERE id = 1 OR 1 = 1
DELETE FROM t WHERE id = 1 OR 1 = 1
-- @case: DELETE FROM t WHERE (TRUE)
DELETE FROM t WHERE (TRUE)
-- @case: DELETE t1 FROM t1 JOIN t2 ON t1.id = t2.id WHERE t2.x = 1
DELETE t1 FROM t1 JOIN t2 ON t1.id = t2.id WHERE t2.x = 1
-- @case: UPDATE t1 JOIN t2 ON t1.id = t2.id SET t1.a = 1
UPDATE t1 JOIN t2 ON t1.id = t2.id SET t1.a = 1
-- @case: TRUNCATE TABLE t
TRUNCATE TABLE t
-- @case: RENAME TABLE a TO b
RENAME TABLE a TO b
-- @case: ALTER TABLE t DROP INDEX i
ALTER TABLE t DROP INDEX i
-- @case: ALTER TABLE t TRUNCATE PARTITION p0
ALTER TABLE t TRUNCATE PARTITION p0
-- @case: DROP DATABASE shop
DROP DATABASE shop
-- @case: CREATE TABLE t2 AS SELECT * FROM t
CREATE TABLE t2 AS SELECT * FROM t
-- @case: GRANT ALL ON *.* TO bob
GRANT ALL ON *.* TO bob
-- @case: ANALYZE TABLE t
ANALYZE TABLE t
-- @case: OPTIMIZE TABLE t
OPTIMIZE TABLE t
-- @case: REPAIR TABLE t
REPAIR TABLE t
-- @case: CALL p()
CALL p()
-- @case: HANDLER t OPEN
HANDLER t OPEN
-- @case: FLUSH PRIVILEGES
FLUSH PRIVILEGES
-- @case: KILL 42
KILL 42
-- @case: /*!40101 SET NAMES utf8 */
/*!40101 SET NAMES utf8 */
-- @case: /*!50001 DROP VIEW IF EXISTS v*/
/*!50001 DROP VIEW IF EXISTS v*/
-- @case: /*!40000 ALTER TABLE t DISABLE KEYS */
/*!40000 ALTER TABLE t DISABLE KEYS */
-- @case: EXPLAIN t
EXPLAIN t
-- @case: EXPLAIN
EXPLAIN
-- @case: SELECT a INTO
SELECT a INTO
-- @case: (SELECT 1 INTO OUTFILE '/tmp/x')
(SELECT 1 INTO OUTFILE '/tmp/x')
-- @case: TABLE t INTO OUTFILE '/tmp/x'
TABLE t INTO OUTFILE '/tmp/x'
-- @case: VALUES ROW(1) INTO @v
VALUES ROW(1) INTO @v
-- @case: SET GLOBAL read_only := 0
SET GLOBAL read_only := 0
-- @case: DESC ANALYZE DELETE FROM t
DESC ANALYZE DELETE FROM t
-- @case: ANALYZE DELETE FROM t
ANALYZE DELETE FROM t
-- @case: SET GLOBAL read_only = "OFF"
SET GLOBAL read_only = "OFF"
-- @case: /*!99999 DELETE FROM t WHERE id IN */ (SELECT 1)
/*!99999 DELETE FROM t WHERE id IN */ (SELECT 1)
-- @case: REPLACE with options and SET
REPLACE LOW_PRIORITY INTO t SET a = 1
-- @case: REPLACE without INTO, from a query
REPLACE t SELECT * FROM s
-- @case: a WHERE of 1 <=> 1
DELETE FROM t WHERE 1 <=> 1
-- @case: a trigger whose one statement deletes every row
CREATE TRIGGER tr BEFORE INSERT ON t FOR EACH ROW DELETE FROM x
-- @case: a trigger with a definer and an order
CREATE DEFINER = CURRENT_USER TRIGGER tr AFTER INSERT ON t FOR EACH ROW FOLLOWS other DELETE FROM x WHERE 1
-- @case: a trigger that sets a column of the new row
CREATE TRIGGER tr BEFORE UPDATE ON t FOR EACH ROW SET NEW.a = 1
-- @case: a trigger whose one statement replaces rows
CREATE TRIGGER tr AFTER INSERT ON t FOR EACH ROW REPLACE INTO log VALUES (NEW.id)
