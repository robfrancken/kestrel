import { tokenize, unquoteIdentifier, type SqlDialect, type Token } from '@suite/sql-tools';

// The functions that reach files, the network or SQL held in a string, and the text the tokenizer can't read the way
// the server will. The MCP bridge refuses both before the gate (WP 5.18 plan §3.2.1); the gate gives SQL from origin
// `ai` the reason reachesOutside for either, so it asks at every level (WP 5.17 plan §3.5). Read-only stops writes,
// not these: a superuser, MySQL's FILE privilege, or dblink, postgres_fdw or http installed would let them through, so
// this list is the guard, and a list can miss one. A user function that happens to match counts too, by name, and so
// does one in a listed schema (`aws_s3.table_import_from_s3`).
//
// Text the tokenizer can't read the way the server will (security review of #433): on Postgres and its compatible
// engines, a `U&"…"` name or a UESCAPE, which can spell any function; on MySQL and MariaDB, a backslash in a string,
// which escapes or not as the server's sql_mode says. With ANSI_QUOTES a `"…"` string is a name, so one followed by `(`
// is checked as a call.

/** Postgres's listed functions, which its compatible engines share (WP 5.6). */
const POSTGRES_OUTSIDE: readonly string[] = [
  'pg_read_file',
  'pg_read_binary_file',
  'pg_ls_*',
  'pg_stat_file',
  'dblink*',
  'http*',
  'pg_notify',
  'lo_*',
  'query_to_xml*',
  'cursor_to_xml*',
  'ts_stat',
  'ts_rewrite',
  'crosstab*',
  'connectby',
  // adminpack
  'pg_file_unlink',
  'pg_file_rename',
  'pg_file_sync',
  'pg_logdir_ls',
  // Aurora and RDS: S3 and Lambda
  'aws_s3*',
  'query_export_to_s3',
  'aws_lambda*',
  'invoke',
];

/**
 * ClickHouse's (WP 5.5 §2.11): sql-tools' side-effect list (table functions, engines and dictionary sources that reach
 * outside the server), prefixes for the families that list can't keep up with (`icebergS3Cluster`, `deltaLakeLocal`,
 * and whatever a release adds), and the functions that load a dictionary's or a join's outside source, or read the
 * server's configuration.
 */
const CLICKHOUSE_OUTSIDE: readonly string[] = [
  'iceberg*',
  'deltalake*',
  'hudi*',
  'paimon*',
  'azure*',
  's3*',
  'hdfs*',
  'url*',
  'file*',
  'remote*',
  'mysql*',
  'postgresql*',
  'mongo*',
  'materializedpostgresql',
  'datalakecatalog',
  'gcs',
  'oss',
  'cosn',
  'cluster',
  'clusterallreplicas',
  'redis',
  'sqlite',
  'jdbc',
  'odbc',
  'executable',
  'executablepool',
  'arrowflight',
  'kafka',
  'nats',
  'rabbitmq',
  'http',
  'ytsaurus',
  'dictget*',
  'joinget',
  'getmacro',
  'getserversetting',
];

/**
 * The functions that reach outside the connection, by engine; `*` matches by prefix. An engine without a list takes
 * its dialect's (a Postgres-compatible engine, Postgres's). CockroachDB and Redshift have dialects of their own, so
 * they name Postgres's list (WP 5.6); WP 5.3 adds `sqlserver` when that engine lands.
 */
export const OUTSIDE_FUNCTIONS: Readonly<Record<string, readonly string[]>> = {
  postgres: POSTGRES_OUTSIDE,
  cockroachdb: POSTGRES_OUTSIDE,
  redshift: POSTGRES_OUTSIDE,
  // Aurora MySQL's lambda_sync and lambda_async
  mysql: ['load_file', 'sys_exec', 'sys_eval', 'lambda_sync', 'lambda_async'],
  mariadb: ['load_file', 'sys_exec', 'sys_eval', 'lambda_sync', 'lambda_async'],
  clickhouse: CLICKHOUSE_OUTSIDE,
};

/** `table`'s list for `engine`, with its dialect's when they differ. */
export function listFor(
  table: Readonly<Record<string, readonly string[]>>,
  engine: string,
  dialect: SqlDialect,
) {
  const own = table[engine] ?? [];
  return dialect === engine ? own : [...own, ...(table[dialect] ?? [])];
}

const matches = (name: string, entry: string): boolean =>
  entry.endsWith('*') ? name.startsWith(entry.slice(0, -1)) : name === entry;

const NAME_TYPES: ReadonlySet<Token['type']> = new Set(['identifier', 'keyword', 'quotedIdentifier']);
const MYSQL_FAMILY: ReadonlySet<SqlDialect> = new Set(['mysql', 'mariadb']);
/** The dialects that read `U&"…"` names and UESCAPE (WP 5.6: CockroachDB's and Redshift's too). */
const POSTGRES_FAMILY: ReadonlySet<SqlDialect> = new Set(['postgres', 'cockroachdb', 'redshift']);

export const meaningfulTokens = (sql: string, dialect: SqlDialect): Token[] =>
  tokenize(sql, dialect).filter((t) => t.type !== 'whitespace' && t.type !== 'comment');

/** A name as the server reads it: unquoted, case-folded. A `"…"` string is one on MySQL with ANSI_QUOTES. */
function nameOf(token: Token, dialect: SqlDialect): string | null {
  // ClickHouse's `“…”` names take no escapes and no doubled quotes.
  if (token.type === 'quotedIdentifier' && token.text.startsWith('“'))
    return token.text.slice(1, -1).toLowerCase();
  if (token.type === 'quotedIdentifier') return unquoteIdentifier(token.text).toLowerCase();
  if (token.type === 'string' && MYSQL_FAMILY.has(dialect) && token.text.startsWith('"'))
    return unquoteIdentifier(token.text).toLowerCase();
  return NAME_TYPES.has(token.type) ? token.text.toLowerCase() : null;
}

/**
 * The names of every call in `sql`, each with the parts of its qualifier (`aws_s3.table_import_from_s3` gives both). A
 * call is a name followed by `(`, comments and spaces between them skipped, so text in strings and comments never
 * matches.
 */
function calls(tokens: readonly Token[], dialect: SqlDialect): string[][] {
  const found: string[][] = [];
  for (let i = 0; i + 1 < tokens.length; i++) {
    if (tokens[i + 1]!.text !== '(') continue;
    const name = nameOf(tokens[i]!, dialect);
    if (name === null) continue;
    const parts = [name];
    for (let j = i - 1; j > 0 && tokens[j]!.text === '.'; j -= 2) {
      const part = nameOf(tokens[j - 1]!, dialect);
      if (part === null) break;
      parts.push(part);
    }
    found.push(parts);
  }
  return found;
}

/** The first name of `listed` that `tokens` call, as written but unquoted and case-folded, or null. */
export function calledFrom(
  tokens: readonly Token[],
  dialect: SqlDialect,
  listed: readonly string[],
): string | null {
  if (listed.length === 0) return null;
  for (const parts of calls(tokens, dialect)) {
    const name = parts.find((part) => listed.some((entry) => matches(part, entry)));
    if (name !== undefined) return name;
  }
  return null;
}

/** The first listed function `sql` calls, or null. */
export function outsideFunction(sql: string, dialect: SqlDialect, engine: string): string | null {
  return calledFrom(meaningfulTokens(sql, dialect), dialect, listFor(OUTSIDE_FUNCTIONS, engine, dialect));
}

/** Why the server could read `sql` otherwise than the tokenizer does, as what it holds and why, or null. */
export function ambiguity(sql: string, dialect: SqlDialect): string | null {
  const tokens = tokenize(sql, dialect);
  if (POSTGRES_FAMILY.has(dialect)) {
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (NAME_TYPES.has(token.type) && token.text.toLowerCase() === 'uescape')
        return 'UESCAPE: a Unicode-escaped name can spell any function';
      if (
        token.type === 'identifier' &&
        token.text.toLowerCase() === 'u' &&
        tokens[i + 1]?.text === '&' &&
        tokens[i + 2]?.type === 'quotedIdentifier'
      )
        return 'a U&"…" name: it can spell any function';
    }
  }
  if (MYSQL_FAMILY.has(dialect) && tokens.some((t) => t.type === 'string' && t.text.includes('\\')))
    return 'a backslash in a string on MySQL or MariaDB: the server’s sql_mode decides where the string ends';
  if (dialect === 'clickhouse' && tokens.some((t) => t.type === 'quotedIdentifier' && t.text.includes('\\')))
    return 'a backslash in a quoted name on ClickHouse: its escapes can spell any function';
  return null;
}

/**
 * Whether `sql` reaches outside the connection (WP 5.17 plan §3.5): the listed function it calls, or why the tokenizer
 * can't read it plainly; null when neither.
 */
export const reachesOutside = (sql: string, dialect: SqlDialect, engine: string): string | null =>
  outsideFunction(sql, dialect, engine) ?? ambiguity(sql, dialect);
