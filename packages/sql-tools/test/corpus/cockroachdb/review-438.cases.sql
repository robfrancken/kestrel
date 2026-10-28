-- The probes of the security review of #438 (WP 5.6 PR 2): non-ASCII letters CockroachDB folds to ASCII, the
-- search path and set_config, read-only settings, and a reserved word before a statement source.
-- @case: dotless i in JOIN before a statement source
SELECT * FROM t JOıN [DELETE FROM u RETURNING id] ON true
-- @case: dotted I in JOIN before a statement source
SELECT * FROM t JOİN [DELETE FROM u RETURNING id] ON true
-- @case: dotless i in LEFT JOIN before an UPDATE
SELECT * FROM t LEFT JOıN [UPDATE u SET a = 1 RETURNING a] ON true
-- @case: Kelvin sign in SHOW BACKUPS
SHOW BACKUPS IN 'http://evil'
-- @case: Kelvin sign in SHOW BACKUP
SHOW BACKUP FROM LATEST IN 's3://x'
-- @case: dotless i in crdb_internal
SELECT crdb_ınternal.force_panic('x')
-- @case: dotted I in crdb_internal
SELECT crdb_İnternal.force_panic('x')
-- @case: dotted I in CRDB_INTERNAL
SELECT CRDB_İNTERNAL.force_panic('x')
-- @case: dotless i in set_config
SELECT set_confıg('default_transaction_read_only','off',false)
-- @case: dotted I in set_config
SELECT set_confİg('default_transaction_read_only', 'off', false)
-- @case: dotless i in a DELETE's RETURNING
DELETE FROM t WHERE true RETURNıNG id
-- @case: dotless i in an UPDATE's RETURNING
UPDATE t SET a = 1 WHERE true RETURNıNG a
-- @case: dotless i in a DELETE's LIMIT
DELETE FROM t WHERE true LıMIT 100000
-- @case: dotted I in a read-only setting
SET default_transactİon_read_only = off
-- @case: dotted I in READ WRITE characteristics
SET SESSION CHARACTERISTICS AS TRANSACTION READ WRİTE
-- @case: dotted I in SET TRANSACTION READ WRITE
SET TRANSACTION READ WRİTE
-- @case: dotted I in BEGIN READ WRITE
BEGIN READ WRİTE
-- @case: dotted I in INSERT
İNSERT INTO t VALUES (1)
-- @case: dotted I in an INSERT statement source
SELECT * FROM [İNSERT INTO t VALUES (1) RETURNING 1]
-- @case: dotted I in EXPLAIN ANALYZE DELETE
EXPLAİN ANALYZE DELETE FROM t
-- @case: dotted I in SELECT INTO
SELECT 1 İNTO t
-- @case: dotted I in pg_terminate_backend
SELECT pg_termİnate_backend(1)
-- @case: dotted I in a search path
SET search_path = crdb_İnternal
-- @case: dotless i in a search path
SET search_path = crdb_ınternal
-- @case: dotless i in a quoted name stays itself
SELECT "crdb_ınternal".f()
-- @case: search path from an escape string with a hex escape
SET search_path = e'crdb\x5finternal'
-- @case: search path from an escape string with an octal escape
SET search_path = e'crdb\137internal'
-- @case: search path from two adjacent literals
SET search_path = 'crdb_' 'internal'
-- @case: search path from a Unicode-escaped literal
SET search_path = U&'crdb\005finternal'
-- @case: search path naming crdb_internal in quotes
SET search_path = "crdb_internal"
-- @case: search path naming crdb_internal in a literal list
SET search_path = 'public, crdb_internal'
-- @case: search path of plain names
SET search_path TO public, app
-- @case: search path of a plain literal
SET search_path = 'public, app'
-- @case: search path with a quoted name
SET LOCAL search_path = "$user", public
-- @case: SET SCHEMA
SET SCHEMA 'app'
-- @case: SET SCHEMA from an escape string
SET SCHEMA e'crdb\x5finternal'
-- @case: search path set to DEFAULT
SET search_path TO DEFAULT
-- @case: set_config of a concatenated search path
SELECT set_config('search_path', 'crdb_' || 'internal', false)
-- @case: set_config with its name in parentheses
SELECT set_config(('search_path'), 'crdb_internal', false)
-- @case: set_config of an escape-string search path
SELECT set_config('search_path', e'crdb\x5finternal', false)
-- @case: set_config of a computed search path
SELECT set_config('search_path', current_setting('x'), false)
-- @case: set_config of read-only with its name in parentheses
SELECT set_config(('default_transaction_read_only'), 'off', false)
-- @case: set_config of read-only with its value in parentheses
SELECT set_config('default_transaction_read_only', ('off'), false)
-- @case: set_config of read-only to a concatenation
SELECT set_config('default_transaction_read_only', 'of'||'f', false)
-- @case: set_config turning read-only off
SELECT set_config('default_transaction_read_only', 'off', false)
-- @case: set_config of a plain search path
SELECT set_config('search_path', 'app', false)
-- @case: quoted read-only setting name
SET "default_transaction_read_only" = off
-- @case: read-only off with a leading space
SET default_transaction_read_only = ' off'
-- @case: read-only off with a trailing space
SET default_transaction_read_only = 'off '
-- @case: read-only set on
SET default_transaction_read_only = on
-- @case: read-only set true in a literal
SET default_transaction_read_only TO 'true'
-- @case: LATERAL statement source
SELECT * FROM t, LATERAL [DELETE FROM u RETURNING id]
