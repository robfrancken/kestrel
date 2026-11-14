-- Classifier cases (clickhouse, WP 5.5 PR 2, plan §2.10): one or more per row of the classification table, Review
-- Focus 3 (mutations inside an ALTER), and the calls that reach outside the server.
-- @case: SELECT
SELECT a FROM t WHERE b = 1 FORMAT JSON
-- @case: SELECT with a ternary
SELECT a ? b : c FROM t
-- @case: SELECT from a local table function
SELECT * FROM numbers(10)
-- @case: WITH a subquery
WITH t AS (SELECT 1) SELECT * FROM t
-- @case: WITH an expression
WITH 1 AS x, (SELECT max(a) FROM t) AS m SELECT x, m
-- @case: WITH a side effect
WITH (SELECT * FROM url('http://x', CSV)) AS u SELECT 1
-- @case: EXISTS
EXISTS TABLE t
-- @case: SHOW CREATE TABLE
SHOW CREATE TABLE t
-- @case: DESCRIBE
DESCRIBE t
-- @case: DESC
DESC TABLE t
-- @case: DESCRIBE a table function
DESCRIBE url('http://x', CSV)
-- @case: CHECK TABLE
CHECK TABLE t
-- @case: CHECK GRANT
CHECK GRANT SELECT ON t
-- @case: EXPLAIN
EXPLAIN SELECT 1
-- @case: EXPLAIN AST
EXPLAIN AST SELECT 1
-- @case: EXPLAIN ESTIMATE
EXPLAIN ESTIMATE SELECT count() FROM t
-- @case: EXPLAIN with settings of a DELETE
EXPLAIN PLAN indexes = 1 DELETE FROM t WHERE 1
-- @case: EXPLAIN of an INSERT
EXPLAIN PIPELINE INSERT INTO t SELECT 1
-- @case: EXPLAIN of an outside call
EXPLAIN SELECT * FROM file('x')
-- @case: INSERT
INSERT INTO t VALUES (1)
-- @case: INSERT INTO TABLE
INSERT INTO TABLE t SELECT 1
-- @case: INSERT INTO FUNCTION
INSERT INTO FUNCTION icebergS3Cluster('c', 'https://b/x') SELECT 1
-- @case: INSERT INTO FUNCTION s3
INSERT INTO FUNCTION s3('https://b/x', 'CSV') SELECT 1
-- @case: INSERT from an outside call
INSERT INTO t SELECT * FROM url('http://x', CSV)
-- @case: lightweight DELETE
DELETE FROM t WHERE id = 1
-- @case: lightweight DELETE without WHERE
DELETE FROM t
-- @case: lightweight DELETE WHERE 1 with settings
DELETE FROM t WHERE 1 SETTINGS lightweight_deletes_sync = 2
-- @case: lightweight UPDATE
UPDATE t SET a = 1 WHERE id = 1
-- @case: lightweight UPDATE without WHERE
UPDATE t SET a = 1
-- @case: ALTER UPDATE
ALTER TABLE t UPDATE x = 1 WHERE id = 1
-- @case: ALTER UPDATE WHERE 1
ALTER TABLE t UPDATE x = 1 WHERE 1
-- @case: ALTER UPDATE WHERE true
ALTER TABLE t UPDATE x = 1 WHERE true
-- @case: ALTER UPDATE of two columns
ALTER TABLE t UPDATE a = 1, b = 2 WHERE id = 1
-- @case: ALTER UPDATE with a subquery
ALTER TABLE t UPDATE a = 1 WHERE id IN (SELECT id FROM u)
-- @case: ALTER UPDATE in a partition
ALTER TABLE t UPDATE a = 1 IN PARTITION 1 WHERE 1 = 1
-- @case: ALTER DELETE
ALTER TABLE t DELETE WHERE id = 1
-- @case: ALTER DELETE WHERE true
ALTER TABLE t DELETE WHERE true
-- @case: ALTER DELETE WHERE 1 = 1
ALTER TABLE t DELETE WHERE 1 = 1
-- @case: ALTER DELETE on a cluster
ALTER TABLE db.t ON CLUSTER c DELETE WHERE id = 1
-- @case: ALTER DELETE with settings
ALTER TABLE t DELETE WHERE 1 SETTINGS mutations_sync = 2
-- @case: ALTER with a structure change and a mutation
ALTER TABLE t ADD COLUMN c UInt8, DELETE WHERE id = 1
-- @case: ALTER with two mutations
ALTER TABLE t DELETE WHERE id = 1, UPDATE a = 1 WHERE 1
-- @case: ALTER DELETE WHERE 1, then a drop
ALTER TABLE t DELETE WHERE 1, DROP COLUMN c
-- @case: ALTER UPDATE with a function named like an action
ALTER TABLE t UPDATE a = replace(a, 'x', 'y') WHERE id = 1
-- @case: ALTER DROP COLUMN c
ALTER TABLE t DROP COLUMN c
-- @case: ALTER DROP PARTITION 202610
ALTER TABLE t DROP PARTITION 202610
-- @case: ALTER DROP PART 'p'
ALTER TABLE t DROP PART 'p'
-- @case: ALTER DROP DETACHED PARTITION 1
ALTER TABLE t DROP DETACHED PARTITION 1
-- @case: ALTER DROP DETACHED PART 'p'
ALTER TABLE t DROP DETACHED PART 'p'
-- @case: ALTER DROP INDEX i
ALTER TABLE t DROP INDEX i
-- @case: ALTER DETACH PARTITION 1
ALTER TABLE t DETACH PARTITION 1
-- @case: ALTER DETACH PART 'p'
ALTER TABLE t DETACH PART 'p'
-- @case: ALTER REPLACE PARTITION 1 FROM s
ALTER TABLE t REPLACE PARTITION 1 FROM s
-- @case: ALTER MOVE PARTITION 1 TO TABLE s
ALTER TABLE t MOVE PARTITION 1 TO TABLE s
-- @case: ALTER MODIFY TTL d + INTERVAL 1 DAY
ALTER TABLE t MODIFY TTL d + INTERVAL 1 DAY
-- @case: ALTER MATERIALIZE TTL
ALTER TABLE t MATERIALIZE TTL
-- @case: ALTER CLEAR COLUMN c IN PARTITION 1
ALTER TABLE t CLEAR COLUMN c IN PARTITION 1
-- @case: ALTER CLEAR INDEX i
ALTER TABLE t CLEAR INDEX i
-- @case: ALTER ADD COLUMN
ALTER TABLE t ADD COLUMN c UInt8
-- @case: ALTER MODIFY COMMENT
ALTER TABLE t MODIFY COMMENT 'x'
-- @case: ALTER FREEZE
ALTER TABLE t FREEZE
-- @case: ALTER UNFREEZE WITH NAME 'b'
ALTER TABLE t UNFREEZE WITH NAME 'b'
-- @case: ALTER FETCH PARTITION 1 FROM '/clickhouse/tables/t'
ALTER TABLE t FETCH PARTITION 1 FROM '/clickhouse/tables/t'
-- @case: ALTER MOVE PARTITION 1 TO DISK 'd'
ALTER TABLE t MOVE PARTITION 1 TO DISK 'd'
-- @case: ALTER MOVE PART 'p' TO VOLUME 'v'
ALTER TABLE t MOVE PART 'p' TO VOLUME 'v'
-- @case: DETACH TABLE t
DETACH TABLE t
-- @case: DETACH TABLE t PERMANENTLY
DETACH TABLE t PERMANENTLY
-- @case: DETACH VIEW v
DETACH VIEW v
-- @case: DETACH DICTIONARY d
DETACH DICTIONARY d
-- @case: DETACH DATABASE d
DETACH DATABASE d
-- @case: ATTACH TABLE FROM a path
ATTACH TABLE t FROM '/var/x' (a UInt8) ENGINE = Log
-- @case: ATTACH TABLE
ATTACH TABLE t
-- @case: CREATE TABLE
CREATE TABLE t (a UInt8) ENGINE = MergeTree ORDER BY a
-- @case: DROP TABLE
DROP TABLE t
-- @case: TRUNCATE
TRUNCATE TABLE t
-- @case: RENAME
RENAME TABLE a TO b
-- @case: EXCHANGE
EXCHANGE TABLES a AND b
-- @case: UNDROP
UNDROP TABLE t
-- @case: GRANT
GRANT SELECT ON t TO u
-- @case: REVOKE
REVOKE SELECT ON t FROM u
-- @case: MOVE
MOVE USER u TO local_directory
-- @case: SET DEFAULT ROLE
SET DEFAULT ROLE r TO u
-- @case: an S3 engine
CREATE TABLE t (a UInt8) ENGINE = S3('https://b/x', 'CSV')
-- @case: a URL engine without columns
CREATE TABLE t ENGINE = URL('http://x', CSV)
-- @case: a Kafka engine without parentheses
CREATE TABLE k (a String) ENGINE = Kafka SETTINGS kafka_broker_list = 'h:9092'
-- @case: a quoted Kafka engine
CREATE TABLE k (a String) ENGINE = `Kafka` SETTINGS kafka_broker_list = 'h:9092'
-- @case: a MySQL database engine
CREATE DATABASE d ENGINE = MySQL('h:3306', 'db', 'u', 'p')
-- @case: a MySQL dictionary source
CREATE DICTIONARY d (id UInt64) PRIMARY KEY id SOURCE(MYSQL(host 'h')) LAYOUT(FLAT()) LIFETIME(0)
-- @case: url
SELECT * FROM url('http://x', CSV)
-- @case: a backtick-quoted url
SELECT * FROM `url`('x')
-- @case: a Unicode-quoted url
SELECT * FROM “url”('x')
-- @case: an escape in a quoted call
SELECT * FROM `ur\l`('x')
-- @case: remoteSecure
SELECT * FROM remoteSecure('h', db.t)
-- @case: a call inside a subquery
SELECT a FROM t WHERE a IN (SELECT a FROM s3('https://b/x'))
-- @case: SET
SET max_threads = 4
-- @case: SET readonly = 0
SET readonly = 0
-- @case: SET readonly = 2
SET readonly = 2
-- @case: SET readonly = 1
SET readonly = 1
-- @case: SET readonly to a quoted zero
SET readonly = '0'
-- @case: SET a quoted readonly = 0
SET `readonly` = 0
-- @case: SET readonly = 0 after another setting
SET max_threads = 1, readonly = 0
-- @case: SET ROLE
SET ROLE r
-- @case: USE
USE db
-- @case: a query's SETTINGS readonly = 0
SELECT 1 SETTINGS readonly = 0
-- @case: an INSERT's SETTINGS readonly = 0
INSERT INTO t SETTINGS readonly = 0 VALUES (1)
-- @case: a query's other settings
SELECT 1 SETTINGS max_threads = 1
-- @case: a column named readonly
SELECT * FROM t WHERE readonly = 0
-- @case: SYSTEM DROP DNS CACHE
SYSTEM DROP DNS CACHE
-- @case: KILL QUERY WHERE 1
KILL QUERY WHERE 1
-- @case: OPTIMIZE TABLE t FINAL
OPTIMIZE TABLE t FINAL
-- @case: BACKUP TABLE t TO Disk('b', 'x')
BACKUP TABLE t TO Disk('b', 'x')
-- @case: RESTORE TABLE t FROM Disk('b', 'x')
RESTORE TABLE t FROM Disk('b', 'x')
-- @case: WATCH lv
WATCH lv
-- @case: INTO OUTFILE
SELECT 1 INTO OUTFILE 'x'
-- @case: INTO OUTFILE after an INSERT
INSERT INTO t SELECT * FROM u INTO OUTFILE 'x'
-- @case: anything else
CALL p()
-- @case: BEGIN
BEGIN
-- @case: BEGIN TRANSACTION
BEGIN TRANSACTION
-- @case: COMMIT
COMMIT
-- @case: ROLLBACK
ROLLBACK
-- @case: INSERT INTO TABLE FUNCTION
INSERT INTO TABLE FUNCTION icebergS3Cluster('c', 'https://b/x') SELECT 1
-- @case: INSERT FROM INFILE
INSERT INTO t FROM INFILE 'data.csv' FORMAT CSV
-- @case: a substitution called as a function
SELECT {f:Identifier}('http://x', CSV)
-- @case: a substitution as a table
SELECT * FROM {t:Identifier}
-- @case: PARALLEL WITH after a SET
SET max_threads = 1 PARALLEL WITH DROP TABLE t
-- @case: PARALLEL WITH after USE
USE db PARALLEL WITH DROP TABLE t
-- @case: PARALLEL WITH after a SELECT
SELECT 1 PARALLEL WITH DROP DATABASE d
-- @case: PARALLEL WITH after SHOW
SHOW TABLES PARALLEL WITH TRUNCATE TABLE t
-- @case: PARALLEL WITH after a CREATE
CREATE TABLE a (x UInt8) ENGINE = Memory PARALLEL WITH DROP TABLE b
-- @case: PARALLEL WITH of two writes
INSERT INTO t VALUES (1) PARALLEL WITH DELETE FROM u
-- @case: PARALLEL WITH of two reads
SELECT 1 PARALLEL WITH SELECT 2
-- @case: PARALLEL WITH turning readonly off
SELECT 1 PARALLEL WITH SET readonly = 0
-- @case: a parenthesised DELETE
ALTER TABLE t (DELETE WHERE 1)
-- @case: a parenthesised DROP PARTITION
ALTER TABLE t (DROP PARTITION 1)
-- @case: a parenthesised MODIFY TTL
ALTER TABLE t (MODIFY TTL d + INTERVAL 1 DAY)
-- @case: a parenthesised FREEZE
ALTER TABLE t (FREEZE)
-- @case: a parenthesised FETCH PARTITION
ALTER TABLE t (FETCH PARTITION 1 FROM '/zk')
-- @case: a parenthesised MOVE PARTITION TO DISK
ALTER TABLE t (MOVE PARTITION 1 TO DISK 'd')
-- @case: parenthesised actions with a structure change
ALTER TABLE t (ADD COLUMN c UInt8, DELETE WHERE 1)
-- @case: two parenthesised actions
ALTER TABLE t (UPDATE a = 1 WHERE true), (DROP COLUMN c)
-- @case: doubly parenthesised actions on a cluster
ALTER TABLE db.t ON CLUSTER c ((DELETE WHERE id = 1))
-- @case: a parenthesised action of a temporary table
ALTER TEMPORARY TABLE t (DELETE WHERE 1)
-- @case: icebergS3Cluster
SELECT * FROM icebergS3Cluster('c', 'https://b/x')
-- @case: deltaLakeLocal
SELECT * FROM deltaLakeLocal('/x')
-- @case: paimonS3
SELECT * FROM paimonS3('https://b/x')
-- @case: hudiCluster
SELECT * FROM hudiCluster('c', 'https://b/x')
-- @case: gcsCluster
SELECT * FROM gcsCluster('c', 'https://b/x')
-- @case: hive
SELECT * FROM hive('thrift://h:9083', 'db', 't', 'a String', 'a')
-- @case: a local function under a family prefix fails closed
SELECT URLHash('http://x')
-- @case: a DELETE after WITH
WITH (SELECT 1) AS x DELETE FROM t WHERE 1
-- @case: an INSERT after WITH
WITH 1 AS x INSERT INTO t SELECT x
-- @case: a DETACH after WITH
WITH 1 AS x DETACH TABLE t
-- @case: an OPTIMIZE after WITH
WITH 1 AS x OPTIMIZE TABLE t
-- @case: a REPLACE transformer after WITH
WITH 1 AS x SELECT * REPLACE (a + x AS a) FROM t
-- @case: an S3Queue engine
CREATE TABLE q (a String) ENGINE = S3Queue('https://b/*', 'CSV')
-- @case: an AzureQueue engine
CREATE TABLE q (a String) ENGINE = AzureQueue('c', 'x', '*', 'CSV')
-- @case: a Distributed engine
CREATE TABLE d AS t ENGINE = Distributed(c, db, t)
-- @case: a FileLog engine
CREATE TABLE f (a String) ENGINE = FileLog('logs', 'JSONEachRow')
-- @case: a MaterializedPostgreSQL engine
CREATE TABLE p (a UInt8) ENGINE = MaterializedPostgreSQL('h:5432', 'db', 't', 'u', 'p') PRIMARY KEY a
-- @case: a ClickHouse dictionary source
CREATE DICTIONARY d (id UInt64) PRIMARY KEY id SOURCE(CLICKHOUSE(HOST 'h' PORT 9000 TABLE 't')) LAYOUT(FLAT()) LIFETIME(0)
-- @case: a Cassandra dictionary source
CREATE DICTIONARY d (id UInt64) PRIMARY KEY id SOURCE(CASSANDRA(host 'h' keyspace 'k')) LAYOUT(FLAT()) LIFETIME(0)
