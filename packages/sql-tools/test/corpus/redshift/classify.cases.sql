-- Classifier cases (redshift, WP 5.6 PR 2): backslashes escape (Q8), and each batch is also lexed as Postgres does.
-- @case: backslash before a quote, read two ways
SELECT 'a\' || '; DELETE FROM t; --'
-- @case: one statement as Redshift reads it, two as Postgres does
SELECT '\'; DELETE FROM t; --'
-- @case: doubled backslashes read alike
SELECT 'a\\b'
-- @case: doubled quotes and backslashes read alike
SELECT 'a\\''b'
-- @case: bit string ends at its first quote
SELECT b'\'; DELETE FROM t; --'
-- @case: UNLOAD
UNLOAD ('select 1') TO 's3://b/p' IAM_ROLE 'arn:x'
-- @case: UNLOAD with CLEANPATH
UNLOAD ('select 1') TO 's3://b/p' IAM_ROLE 'arn:x' CLEANPATH
-- @case: UNLOAD with ALLOWOVERWRITE
UNLOAD ('select 1') TO 's3://b/p' IAM_ROLE 'arn:x' ALLOWOVERWRITE PARALLEL OFF
-- @case: COPY from S3
COPY t FROM 's3://b/p' IAM_ROLE 'arn:x'
-- @case: COPY to STDOUT
COPY t TO STDOUT
-- @case: query priority
SELECT change_query_priority(42, 'high')
-- @case: statement source
SELECT * FROM [DELETE FROM t RETURNING id]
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
