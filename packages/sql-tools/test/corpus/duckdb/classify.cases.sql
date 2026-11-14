-- Classifier cases (duckdb): FROM-first queries, DuckDB's own query statements, CREATE OR REPLACE TABLE, and what
-- the gate counts as unknown. The statements that reach files and extensions are refused before classification
-- (opensFiles), but still classify as unknown here.
-- @case: FROM t
FROM t
-- @case: FROM t SELECT a
FROM t SELECT a
-- @case: FROM t WHERE a > 1 SELECT a
FROM t WHERE a > 1 SELECT a
-- @case: FROM-first with a side-effect function
FROM t SELECT nextval('s')
-- @case: WITH x AS (SELECT 1) FROM x
WITH x AS (SELECT 1) FROM x
-- @case: SUMMARIZE t
SUMMARIZE t
-- @case: PIVOT t ON a USING sum(b)
PIVOT t ON a USING sum(b)
-- @case: UNPIVOT t ON a, b INTO NAME k VALUE v
UNPIVOT t ON a, b INTO NAME k VALUE v
-- @case: SELECT INTO, which DuckDB refuses
SELECT 1 INTO x
-- @case: DESCRIBE t
DESCRIBE t
-- @case: CREATE OR REPLACE TABLE t AS SELECT 1
CREATE OR REPLACE TABLE t AS SELECT 1
-- @case: CREATE OR REPLACE TEMP TABLE t (a INT)
CREATE OR REPLACE TEMP TABLE t (a INT)
-- @case: CREATE OR REPLACE VIEW v AS SELECT 1
CREATE OR REPLACE VIEW v AS SELECT 1
-- @case: CREATE OR REPLACE MACRO m() AS TABLE SELECT 1
CREATE OR REPLACE MACRO m() AS TABLE SELECT 1
-- @case: CREATE TABLE t (a INT)
CREATE TABLE t (a INT)
-- @case: INSERT OR REPLACE INTO t VALUES (1)
INSERT OR REPLACE INTO t VALUES (1)
-- @case: SET VARIABLE x = 1
SET VARIABLE x = 1
-- @case: PRAGMA database_size
PRAGMA database_size
-- @case: CALL f()
CALL f()
-- @case: CHECKPOINT
CHECKPOINT
-- @case: COPY t TO STDOUT
COPY t TO STDOUT
-- @case: EXPLAIN ANALYZE FROM t
EXPLAIN ANALYZE FROM t
-- @case: EXPLAIN (ANALYZE false) DELETE FROM t runs the delete
EXPLAIN (ANALYZE false) DELETE FROM t
-- @case: EXPLAIN ANALYZE DROP TABLE t
EXPLAIN ANALYZE DROP TABLE t
-- @case: EXPLAIN (ANALYZE, FORMAT json) DROP TABLE t
EXPLAIN (ANALYZE, FORMAT json) DROP TABLE t
-- @case: EXPLAIN ANALYZE TRUNCATE TABLE t
EXPLAIN ANALYZE TRUNCATE TABLE t
-- @case: EXPLAIN ANALYZE ALTER TABLE t RENAME TO u
EXPLAIN ANALYZE ALTER TABLE t RENAME TO u
-- @case: EXPLAIN ANALYZE UPDATE t SET a = (SELECT 1)
EXPLAIN ANALYZE UPDATE t SET a = (SELECT 1)
-- @case: EXPLAIN DROP TABLE t only plans
EXPLAIN DROP TABLE t
-- @case: EXPLAIN (FORMAT json) DELETE FROM t only plans
EXPLAIN (FORMAT json) DELETE FROM t
-- @case: CREATE OR REPLACE UNLOGGED TABLE t AS SELECT 1
CREATE OR REPLACE UNLOGGED TABLE t AS SELECT 1
-- @case: CREATE OR REPLACE LOCAL TEMP TABLE t (a INT)
CREATE OR REPLACE LOCAL TEMP TABLE t (a INT)
-- @case: SELECT * FROM enable_peg_parser()
SELECT * FROM enable_peg_parser()
-- @case: FROM checkpoint()
FROM checkpoint()
-- @case: SELECT * FROM truncate_duckdb_logs()
SELECT * FROM truncate_duckdb_logs()
-- @case: PREPARE p AS DELETE FROM t
PREPARE p AS DELETE FROM t
