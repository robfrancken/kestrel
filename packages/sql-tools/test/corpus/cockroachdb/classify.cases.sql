-- Classifier cases (cockroachdb, WP 5.6 PR 2). The postgres rules hold the same forms.
-- @case: DELETE inside a statement source
SELECT * FROM [DELETE FROM t RETURNING id]
-- @case: DELETE inside a parenthesised statement source
SELECT * FROM [(DELETE FROM t RETURNING id)]
-- @case: bytes literal with an escaped quote before a statement source
SELECT b'x\'', id FROM [DELETE FROM t RETURNING id] --'
-- @case: INSERT inside a statement source of an INSERT
INSERT INTO t SELECT * FROM [DELETE FROM u RETURNING id]
-- @case: UPSERT
UPSERT INTO t VALUES (1)
-- @case: UPSERT in a CTE
WITH x AS (UPSERT INTO t VALUES (1) RETURNING id) SELECT 1
-- @case: BACKUP in a CTE
WITH x AS (BACKUP INTO 's3://b' AS OF SYSTEM TIME '-10s') SELECT 1
-- @case: crdb_internal function
SELECT crdb_internal.reset_sql_stats()
-- @case: quoted crdb_internal with a comment before the dot
SELECT "crdb_internal" /* x */ . reset_sql_stats()
-- @case: search path naming crdb_internal, then an unqualified call
SET search_path = crdb_internal; SELECT reset_sql_stats()
-- @case: cluster setting
SET CLUSTER SETTING sql.defaults.default_int_size = 4
-- @case: EXPLAIN ANALYZE UPSERT
EXPLAIN ANALYZE UPSERT INTO t VALUES (1)
-- @case: EXPLAIN ANALYZE EXPORT
EXPLAIN ANALYZE EXPORT INTO CSV 'nodelocal://1/x' FROM SELECT 1
-- @case: EXPLAIN ANALYZE (DEBUG) DELETE
EXPLAIN ANALYZE (DEBUG) DELETE FROM t
-- @case: SHOW BACKUPS
SHOW BACKUPS IN 's3://b'
-- @case: SHOW BACKUP
SHOW BACKUP 's3://b/x'
-- @case: SHOW JOBS with a side effect
SHOW JOBS SELECT crdb_internal.reset_sql_stats()::INT
-- @case: SHOW TABLES as a statement source
SELECT * FROM [SHOW TABLES] WHERE table_name = 't'
-- @case: array subscripts
SELECT a[1], ARRAY[1, 2] FROM t
-- @case: function by its id
SELECT [FUNCTION 1074](1)
-- @case: reading a crdb_internal table
SELECT * FROM crdb_internal.cluster_queries
-- @case: COPY of a DELETE to STDOUT
COPY (DELETE FROM t RETURNING id) TO STDOUT
-- @case: AS OF SYSTEM TIME
SELECT * FROM t AS OF SYSTEM TIME '-10s'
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
