import { tokenize } from '@suite/sql-tools';

// Functions no DuckDB SQL here may call (WP 5.4 plan §3). They change the whole instance, print outside the session,
// or run SQL built as text, which no check of the typed statement can see. `enable_logging` to a file under the
// lockdown breaks every later statement and aborts the process when the instance closes; the parser must stay the one
// the safety gate reads; the profiler and the progress bars print every statement to the core's own output (review of
// #253). Sessions refuse statements that call them (session.ts), and a database file whose own views or macros call
// them doesn't open (instances.ts).

export const REFUSED_CALLS: ReadonlySet<string> = new Set([
  'ENABLE_LOGGING',
  'DISABLE_LOGGING',
  'TRUNCATE_DUCKDB_LOGS',
  'ENABLE_PEG_PARSER',
  'DISABLE_PEG_PARSER',
  'ENABLE_PROFILING',
  'DISABLE_PROFILING',
  'ENABLE_PROFILE',
  'DISABLE_PROFILE',
  'ENABLE_PROGRESS_BAR',
  'DISABLE_PROGRESS_BAR',
  'ENABLE_PRINT_PROGRESS_BAR',
  'DISABLE_PRINT_PROGRESS_BAR',
  'QUERY',
  'QUERY_TABLE',
  'JSON_EXECUTE_SERIALIZED_SQL',
]);

/**
 * The functions that move a sequence, which a read-only session refuses (review of #253): a sequence advances outside
 * any transaction, so `SET VARIABLE x = nextval('s')` would change the file.
 */
export const SEQUENCE_CALLS: ReadonlySet<string> = new Set(['NEXTVAL', 'SETVAL']);

/**
 * The first function of `names` that `sql` calls, by any name DuckDB reads as it (quoted, any case, qualified), with or
 * without parentheses after PRAGMA; or null.
 */
export function callIn(sql: string, names: ReadonlySet<string>): string | null {
  const tokens = tokenize(sql, 'duckdb').filter((t) => t.type !== 'whitespace' && t.type !== 'comment');
  for (const [i, token] of tokens.entries()) {
    const called = tokens[i + 1]?.text === '(' || tokens[i - 1]?.text.toUpperCase() === 'PRAGMA';
    if (!called) continue;
    const name =
      token.type === 'quotedIdentifier' ? token.text.slice(1, -1).replaceAll('""', '"') : token.text;
    if (names.has(name.toUpperCase())) return name.toLowerCase();
  }
  return null;
}

/** The first refused function `sql` calls (REFUSED_CALLS), or null. */
export const refusedCallIn = (sql: string): string | null => callIn(sql, REFUSED_CALLS);
