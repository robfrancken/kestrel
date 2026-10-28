import type { StatementSummary } from '@suite/contracts';
import { tokenize, unquoteIdentifier, type SqlDialect, type Token } from '@suite/sql-tools';

import { summarize } from '#core/runtime/safety';
import { refusal } from '../handlers';

// WP 5.18 plan §3.2.1 and §3.2.3, layer 1 of the injected-COMMIT regression: before the gate, the bridge takes one
// statement per call, a read for run_query, and no call to a function that reaches files, the network or SQL held in a
// string. Read-only stops writes, not those: a superuser, MySQL's FILE privilege, or dblink, postgres_fdw or http
// installed would let them through, so this list is then the only guard, and a list can miss one. It is the bridge's
// own: the editor and the gate are unchanged. A user function that happens to match is refused too, by name.

/**
 * The functions an agent's statement may not call, by engine; `*` matches by prefix. An engine without a list takes
 * its dialect's (a Postgres-compatible engine, Postgres's). WP 5.6 adds `cockroachdb` and `redshift` with Postgres's
 * list, and WP 5.3 `sqlserver`, when those engines land.
 */
export const MCP_REFUSED_FUNCTIONS: Readonly<Record<string, readonly string[]>> = {
  postgres: [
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
  ],
  mysql: ['load_file', 'sys_exec', 'sys_eval'],
  mariadb: ['load_file', 'sys_exec', 'sys_eval'],
};

/** The list for `engine`, with its dialect's when they differ. */
function refusedFor(engine: string, dialect: SqlDialect): readonly string[] {
  const own = MCP_REFUSED_FUNCTIONS[engine] ?? [];
  return dialect === engine ? own : [...own, ...(MCP_REFUSED_FUNCTIONS[dialect] ?? [])];
}

const matches = (name: string, entry: string): boolean =>
  entry.endsWith('*') ? name.startsWith(entry.slice(0, -1)) : name === entry;

const NAME_TYPES: ReadonlySet<Token['type']> = new Set(['identifier', 'keyword', 'quotedIdentifier']);

/**
 * The first listed function `sql` calls, as written, or null. A call is a name followed by `(`, comments and spaces
 * between them skipped, so text in strings and comments never matches. A qualified name is compared by its last part
 * (`pg_catalog.pg_read_file`), unquoted and case-folded (`"PG_READ_FILE"`).
 */
export function refusedFunction(sql: string, dialect: SqlDialect, engine: string): string | null {
  const refused = refusedFor(engine, dialect);
  if (refused.length === 0) return null;
  const tokens = tokenize(sql, dialect).filter((t) => t.type !== 'whitespace' && t.type !== 'comment');
  for (let i = 0; i + 1 < tokens.length; i++) {
    const token = tokens[i]!;
    if (!NAME_TYPES.has(token.type) || tokens[i + 1]!.text !== '(') continue;
    const name = (
      token.type === 'quotedIdentifier' ? unquoteIdentifier(token.text) : token.text
    ).toLowerCase();
    if (refused.some((entry) => matches(name, entry))) return name;
  }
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
  if (statements.length !== 1 || !statement)
    throw refusal(
      'oneStatement',
      'Send one statement per call',
      'Split the text into one statement per call.',
    );
  const name = refusedFunction(statement.sql, dialect, engine);
  if (name !== null)
    throw refusal(
      'functionNotAllowed',
      `Agents can’t call ${name}: it can reach files, the network or SQL held in a string`,
      'Run it in the app.',
    );
  return statement;
}

/** Checks 2 to 4 of §3.2.1 for run_query and explain_query: one read, which doesn't turn read-only off. */
export function readStatement(sql: string, dialect: SqlDialect, engine: string): StatementSummary {
  const statement = oneStatement(sql, dialect, engine);
  const { kind, destructive, reasons } = statement.classification;
  if (kind !== 'read' || destructive || reasons.includes('disablesReadOnly'))
    throw refusal('readsOnly', 'run_query and explain_query only read', 'Run other statements in the app.');
  return statement;
}
