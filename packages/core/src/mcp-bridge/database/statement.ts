import type { StatementSummary } from '@suite/contracts';
import { countStatements, tokenize, unquoteIdentifier, type SqlDialect, type Token } from '@suite/sql-tools';

import { summarize } from '#core/runtime/safety';
import { isMcpDml, modifyingCte } from '#core/runtime/safety/rules';
import { refusal } from '../handlers';

// WP 5.18 plan §3.2.1 and §3.2.3, layer 1 of the injected-COMMIT regression: before the gate, the bridge takes one
// statement per call, a read for run_query, and no call to a function that reaches files, the network or SQL held in a
// string. Read-only stops writes, not those: a superuser, MySQL's FILE privilege, or dblink, postgres_fdw or http
// installed would let them through, so this list is then the only guard, and a list can miss one. It is the bridge's
// own: the editor and the gate are unchanged. A user function that happens to match is refused too, by name, and so
// is one in a listed schema (`aws_s3.table_import_from_s3`).
//
// Text the tokenizer can't read the way the server will is refused before the list is checked (security review of
// #433): on Postgres and its compatible engines, a `U&"…"` name or a UESCAPE, which can spell any function; on MySQL and MariaDB, a backslash in
// a string, which escapes or not as the server's sql_mode says. With ANSI_QUOTES a `"…"` string is a name, so one
// followed by `(` is checked as a call. Reads that lock rows or take a named lock are refused too, as smoke's SQL
// checks refuse them (deploy/smoke/evaluate.ts).
//
// run_write (§3.2.5) takes the same one statement, under the same rules, and only DML the gate's own rule admits with
// mcpWrites (`isMcpDml`): INSERT, UPDATE, DELETE, MERGE or REPLACE, with no COPY, LOAD, OUTFILE or DUMPFILE, and never
// a destructive one, since that would need a person to confirm it. From the security review of #441, also never a
// MERGE with a THEN DELETE action, which can empty a table with no WHERE to see, a named lock, or a write that starts
// with WITH, which the gate counts as destructive (`modifyingCte`) and would only refuse as needing confirmation.
//
// SQL Server (WP 5.3 plan §2.18): a batch holds statements without semicolons, so "one statement" is sql-tools' count
// of them, never the batches. On top of the list, any EXEC or a procedure called by name (a procedure can do
// anything, and SQL Server's read-only system procedures classify as reads), and a four-part name, which runs on a
// linked server, are refused; so are the lock hints that hold or take update and exclusive locks.

/** Postgres's refused functions, which its compatible engines share (WP 5.6). */
const POSTGRES_REFUSED: readonly string[] = [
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
 * The functions an agent's statement may not call, by engine; `*` matches by prefix. An engine without a list takes
 * its dialect's (a Postgres-compatible engine, Postgres's). CockroachDB and Redshift have dialects of their own, so
 * they name Postgres's list (WP 5.6).
 */
export const MCP_REFUSED_FUNCTIONS: Readonly<Record<string, readonly string[]>> = {
  postgres: POSTGRES_REFUSED,
  cockroachdb: POSTGRES_REFUSED,
  redshift: POSTGRES_REFUSED,
  // Aurora MySQL's lambda_sync and lambda_async
  mysql: ['load_file', 'sys_exec', 'sys_eval', 'lambda_sync', 'lambda_async'],
  mariadb: ['load_file', 'sys_exec', 'sys_eval', 'lambda_sync', 'lambda_async'],
  // WP 5.3: files and other servers, the audit, trace and transaction logs, and password checks
  sqlserver: [
    'openrowset',
    'opendatasource',
    'openquery',
    'fn_get_audit_file',
    'fn_xe_file_target_read_file',
    'fn_trace_gettable',
    'fn_dblog',
    'loginproperty',
    'pwdcompare',
  ],
};

/** Functions that take a lock for longer than the statement, by engine, as MCP_REFUSED_FUNCTIONS. */
const POSTGRES_LOCKS: readonly string[] = [
  'pg_advisory_lock*',
  'pg_advisory_xact_lock*',
  'pg_try_advisory_*',
];
const LOCK_FUNCTIONS: Readonly<Record<string, readonly string[]>> = {
  postgres: POSTGRES_LOCKS,
  cockroachdb: POSTGRES_LOCKS,
  redshift: POSTGRES_LOCKS,
  mysql: ['get_lock'],
  mariadb: ['get_lock'],
};

/** The words after FOR that lock rows (FOR UPDATE, FOR NO KEY UPDATE, FOR SHARE, FOR KEY SHARE). */
const ROW_LOCKS: ReadonlySet<string> = new Set(['update', 'share', 'no', 'key']);
/** T-SQL's table hints that take update or exclusive locks or hold them (SERIALIZABLE is HOLDLOCK's other name). */
const TSQL_LOCK_HINTS: ReadonlySet<string> = new Set([
  'updlock',
  'xlock',
  'holdlock',
  'tablockx',
  'serializable',
]);

/** `table`'s list for `engine`, with its dialect's when they differ. */
function listFor(table: Readonly<Record<string, readonly string[]>>, engine: string, dialect: SqlDialect) {
  const own = table[engine] ?? [];
  return dialect === engine ? own : [...own, ...(table[dialect] ?? [])];
}

const matches = (name: string, entry: string): boolean =>
  entry.endsWith('*') ? name.startsWith(entry.slice(0, -1)) : name === entry;

const NAME_TYPES: ReadonlySet<Token['type']> = new Set(['identifier', 'keyword', 'quotedIdentifier']);
const MYSQL_FAMILY: ReadonlySet<SqlDialect> = new Set(['mysql', 'mariadb']);
/** The dialects that read `U&"…"` names and UESCAPE (WP 5.6: CockroachDB's and Redshift's too). */
const POSTGRES_FAMILY: ReadonlySet<SqlDialect> = new Set(['postgres', 'cockroachdb', 'redshift']);

const meaningfulTokens = (sql: string, dialect: SqlDialect): Token[] =>
  tokenize(sql, dialect).filter((t) => t.type !== 'whitespace' && t.type !== 'comment');

/** A name as the server reads it: unquoted, case-folded. A `"…"` string is one on MySQL with ANSI_QUOTES. */
function nameOf(token: Token, dialect: SqlDialect): string | null {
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
function calledFrom(tokens: readonly Token[], dialect: SqlDialect, listed: readonly string[]): string | null {
  if (listed.length === 0) return null;
  for (const parts of calls(tokens, dialect)) {
    const name = parts.find((part) => listed.some((entry) => matches(part, entry)));
    if (name !== undefined) return name;
  }
  return null;
}

/** The first listed function `sql` calls, or null. */
export function refusedFunction(sql: string, dialect: SqlDialect, engine: string): string | null {
  return calledFrom(meaningfulTokens(sql, dialect), dialect, listFor(MCP_REFUSED_FUNCTIONS, engine, dialect));
}

/** Why the server could read `sql` otherwise than the tokenizer does, or null. */
function ambiguity(sql: string, dialect: SqlDialect): string | null {
  const tokens = tokenize(sql, dialect);
  if (POSTGRES_FAMILY.has(dialect)) {
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (NAME_TYPES.has(token.type) && token.text.toLowerCase() === 'uescape')
        return 'Agents can’t send UESCAPE: a Unicode-escaped name can spell any function';
      if (
        token.type === 'identifier' &&
        token.text.toLowerCase() === 'u' &&
        tokens[i + 1]?.text === '&' &&
        tokens[i + 2]?.type === 'quotedIdentifier'
      )
        return 'Agents can’t send a U&"…" name: it can spell any function';
    }
  }
  if (MYSQL_FAMILY.has(dialect) && tokens.some((t) => t.type === 'string' && t.text.includes('\\')))
    return 'Agents can’t send a backslash in a string on MySQL or MariaDB: the server’s sql_mode decides where the string ends';
  return null;
}

/** The words of `tokens`, lower-cased: keywords and identifiers only, so text in strings and comments never counts. */
const wordsOf = (tokens: readonly Token[]): string[] =>
  tokens.filter((t) => t.type === 'keyword' || t.type === 'identifier').map((t) => t.text.toLowerCase());

/** The named-lock function `tokens` call, or null. */
const namedLock = (tokens: readonly Token[], dialect: SqlDialect, engine: string): string | null =>
  calledFrom(tokens, dialect, listFor(LOCK_FUNCTIONS, engine, dialect));

/** Whether `sql` locks rows (FOR UPDATE, FOR SHARE, LOCK IN SHARE MODE, T-SQL's lock hints) or takes a named lock. */
function locks(sql: string, dialect: SqlDialect, engine: string): boolean {
  const tokens = meaningfulTokens(sql, dialect);
  const words = wordsOf(tokens);
  return (
    words.some(
      (word, index) =>
        (word === 'for' && ROW_LOCKS.has(words[index + 1] ?? '')) ||
        (word === 'lock' && words[index + 1] === 'in') ||
        (dialect === 'sqlserver' && TSQL_LOCK_HINTS.has(word)),
    ) || namedLock(tokens, dialect, engine) !== null
  );
}

/** A name, or the gap a T-SQL name leaves for a part it doesn't give (`srv..dbo.t`). */
const namePart = (token: Token | undefined, dialect: SqlDialect): boolean =>
  token !== undefined && nameOf(token, dialect) !== null;

/** Whether `tokens` hold a name of four parts or more, each `.` apart, a part possibly left out. */
function fourPartName(tokens: readonly Token[], dialect: SqlDialect): boolean {
  for (let i = 0; i < tokens.length; i++) {
    if (!namePart(tokens[i], dialect)) continue;
    let dots = 0;
    let j = i + 1;
    while (tokens[j]?.text === '.') {
      dots++;
      j += namePart(tokens[j + 1], dialect) ? 2 : 1;
    }
    if (dots >= 3) return true;
    i = j - 1;
  }
  return false;
}

/**
 * T-SQL names an agent's statement may not hold anywhere, called or not (review of #452): the logins' password
 * hashes, and other sessions' SQL text.
 */
const TSQL_REFUSED_NAMES: ReadonlySet<string> = new Set([
  'password_hash',
  'sql_logins',
  'dm_exec_sql_text',
  'dm_exec_input_buffer',
]);

/** The words an agent's T-SQL statement may start with, a read's or DML's: a name on its own calls a procedure. */
const TSQL_FIRST_WORDS: ReadonlySet<string> = new Set([
  'select',
  'with',
  'insert',
  'update',
  'delete',
  'merge',
  '(',
]);

/** Why a T-SQL statement can't come from an agent: a procedure it runs, or a linked server it reaches; or null. */
function tsqlRefusal(sql: string): string | null {
  const tokens = meaningfulTokens(sql, 'sqlserver');
  const first = tokens[0]?.text.toLowerCase() ?? '';
  // The tokenizer reads some T-SQL words as names (`execute` in lower case), so words are matched by their text.
  if (tokens.some((t) => (t.type === 'keyword' || t.type === 'identifier') && /^exec(ute)?$/i.test(t.text)))
    return 'Agents can’t run EXEC: a procedure can do anything';
  if (!TSQL_FIRST_WORDS.has(first))
    return 'Agents’ T-SQL starts with SELECT, WITH, INSERT, UPDATE, DELETE or MERGE: a name on its own calls a procedure';
  const refused = tokens
    .map((t) => nameOf(t, 'sqlserver'))
    .find((name) => name !== null && TSQL_REFUSED_NAMES.has(name));
  if (refused !== undefined)
    return `Agents can’t read ${refused}: it holds password hashes or other sessions’ SQL`;
  if (fourPartName(tokens, 'sqlserver'))
    return 'Agents can’t name server.database.schema.object: that runs on a linked server';
  return null;
}

/** Statements that hold anything but comments. */
const meaningful = (statements: StatementSummary[], dialect: SqlDialect): StatementSummary[] =>
  statements.filter((s) =>
    tokenize(s.sql, dialect).some((t) => t.type !== 'whitespace' && t.type !== 'comment'),
  );

/** Checks 2 and 4 of §3.2.1 for any bridge statement: exactly one, calling no listed function. */
export function oneStatement(sql: string, dialect: SqlDialect, engine: string): StatementSummary {
  const statements = meaningful(summarize(sql, dialect), dialect);
  const statement = statements[0];
  // A T-SQL piece is a batch, which may hold several statements.
  if (statements.length !== 1 || !statement || countStatements(statement.sql, dialect) !== 1)
    throw refusal(
      'oneStatement',
      'Send one statement per call',
      'Split the text into one statement per call.',
    );
  const ambiguous = ambiguity(statement.sql, dialect);
  if (ambiguous !== null)
    throw refusal('functionNotAllowed', ambiguous, 'Write it plainly, or run it in the app.');
  const name = refusedFunction(statement.sql, dialect, engine);
  if (name !== null)
    throw refusal(
      'functionNotAllowed',
      `Agents can’t call ${name}: it can reach files, the network or SQL held in a string`,
      'Run it in the app.',
    );
  const tsql = dialect === 'sqlserver' ? tsqlRefusal(statement.sql) : null;
  if (tsql !== null) throw refusal('functionNotAllowed', tsql, 'Run it in the app.');
  return statement;
}

/** Checks 2 to 4 of §3.2.1 for run_query and explain_query: one read, which doesn't turn read-only off. */
export function readStatement(sql: string, dialect: SqlDialect, engine: string): StatementSummary {
  const statement = oneStatement(sql, dialect, engine);
  const { kind, destructive, reasons } = statement.classification;
  if (kind !== 'read' || destructive || reasons.includes('disablesReadOnly'))
    throw refusal('readsOnly', 'run_query and explain_query only read', 'Run other statements in the app.');
  if (locks(statement.sql, dialect, engine))
    throw refusal('readsOnly', 'Agents’ reads don’t lock rows or take named locks', 'Run it in the app.');
  return statement;
}

/** The checks of §3.2.5 for run_write: one DML statement the gate admits with mcpWrites, which isn't destructive. */
export function writeStatement(sql: string, dialect: SqlDialect, engine: string): StatementSummary {
  const statement = oneStatement(sql, dialect, engine);
  if (!isMcpDml(statement, dialect))
    throw refusal(
      'kindNotAllowed',
      'run_write runs one INSERT, UPDATE, DELETE, MERGE or REPLACE, never DDL, COPY, LOAD, a transaction or a session statement',
      'Run other statements in the app.',
    );
  if (statement.classification.destructive)
    throw refusal(
      'kindNotAllowed',
      'Agents never run a destructive statement, such as a DELETE or UPDATE without WHERE',
      'Add a WHERE, or run it in the app, where you can confirm it.',
    );
  if (modifyingCte(statement))
    throw refusal(
      'kindNotAllowed',
      'Agents can’t send a write that starts with WITH: the app can’t yet tell what it changes',
      'Write it without WITH, or run it in the app.',
    );
  const tokens = meaningfulTokens(statement.sql, dialect);
  const words = wordsOf(tokens);
  if (words.some((word, index) => word === 'then' && words[index + 1] === 'delete'))
    throw refusal(
      'kindNotAllowed',
      'Agents can’t run a MERGE with a THEN DELETE action: it can empty a table with no WHERE to see',
      'Delete the rows with a DELETE … WHERE, or run it in the app.',
    );
  const lock = namedLock(tokens, dialect, engine);
  if (lock !== null)
    throw refusal(
      'functionNotAllowed',
      `Agents can’t call ${lock}: a named lock can outlast the write`,
      'Run it in the app.',
    );
  return statement;
}
