// SQL that reaches files, the network or SQL in a string, as MCP's layer 1 and the gate's reachesOutside (origin ai)
// both refuse it, and reads that only look like it. Moved from bridge-sql.test.ts (WP 5.17) so both suites share one
// list: functions.test.ts checks reachesOutside on it, bridge-sql.test.ts the bridge's refusals.

export const POSTGRES_FUNCTIONS = [
  "SELECT pg_read_file('/etc/passwd')",
  "SELECT * FROM pg_ls_dir('.')",
  "SELECT dblink_exec('dbname=x', 'DROP TABLE t')",
  "SELECT http_get('https://example.com')",
  "SELECT pg_notify('c', 'x')",
  "SELECT lo_import('/etc/passwd')",
  "SELECT query_to_xml('DELETE FROM t RETURNING *', true, true, '')",
  `SELECT "PG_READ_FILE"('x')`,
  "SELECT pg_catalog.pg_read_file('x')",
  "SELECT pg_read_file /* a comment */ ('x')",
  "SELECT ts_stat('SELECT 1')",
  // Review of #433, item 1: a Unicode-escaped name spells any function.
  'SELECT U&"\\0070g_read_file"(\'/etc/passwd\')',
  "SELECT u&\"\\0064blink_exec\"('host=evil','DELETE FROM t')",
  "SELECT U&\"!0070g_read_file\" UESCAPE '!' ('/etc/passwd')",
  // Item 3: SQL in a string, adminpack's files, and Aurora's S3 and Lambda.
  "SELECT ts_rewrite('a & b'::tsquery, 'SELECT t, s FROM aliases')",
  "SELECT * FROM crosstab('SELECT 1, 2, 3') AS t(a int, b int)",
  "SELECT * FROM crosstab2('SELECT 1, 2, 3')",
  "SELECT * FROM connectby('t', 'id', 'parent', '1', 0) AS t(id int, parent int, level int)",
  "SELECT pg_file_unlink('postgresql.conf')",
  "SELECT pg_file_rename('a', 'b')",
  "SELECT pg_file_sync('a')",
  'SELECT * FROM pg_logdir_ls()',
  "SELECT * FROM aws_s3.query_export_to_s3('SELECT 1', aws_commons.create_s3_uri('b', 'k', 'r'))",
  "SELECT aws_s3.table_import_from_s3('t', '', '(format csv)', 'b', 'k', 'r')",
  "SELECT aws_lambda.invoke('arn:aws:lambda:x', '{}'::json)",
];
export const MYSQL_FUNCTIONS = [
  "SELECT LOAD_FILE('/etc/passwd')",
  "SELECT sys_exec('id')",
  "SELECT sys_eval('id')",
  // Review of #433, item 3: Aurora MySQL's Lambda calls.
  "SELECT lambda_sync('arn:aws:lambda:x', '{}')",
  "SELECT mysql.lambda_async('arn:aws:lambda:x', '{}')",
  // Item 2: with NO_BACKSLASH_ESCAPES the string ends at the backslash, and with ANSI_QUOTES "…" is a name.
  "SELECT 'a\\', LOAD_FILE(0x2f6574632f706173737764), 'b'",
  'SELECT "LOAD_FILE"(\'/etc/passwd\')',
];

/** Reads that call nothing listed: text in strings and comments, and names that only start the same. */
export const PLAIN_READS = [
  "SELECT 'pg_read_file(1)' AS x",
  'SELECT 1 -- pg_read_file(1)',
  'SELECT pg_read_file_count FROM stats',
  'SELECT lower(name) FROM users',
  'SELECT 1;',
  'SELECT 1; -- done',
  // A Unicode-escaped string is a value, not a name; a bitwise & beside a quoted name is no escape.
  "SELECT U&'\\0041' AS a",
  'SELECT u & "flags" FROM settings',
  // Postgres reads a backslash in a string as itself.
  "SELECT 'C:\\temp' AS path",
  'SELECT * FROM orders FOR_UPDATE',
];
