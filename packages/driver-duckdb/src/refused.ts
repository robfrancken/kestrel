import { tokenize } from '@suite/sql-tools';

// Functions no DuckDB SQL here may call (WP 5.4 plan §3). They change the whole instance, or run SQL built as text,
// which no check of the typed statement can see. `enable_logging` to a file under the lockdown breaks every later
// statement and aborts the process when the instance closes; the parser must stay the one the safety gate reads.
// Sessions refuse statements that call them (session.ts), and a database file whose own views or macros call them
// doesn't open (instances.ts).

export const REFUSED_CALLS: ReadonlySet<string> = new Set([
  'ENABLE_LOGGING',
  'DISABLE_LOGGING',
  'TRUNCATE_DUCKDB_LOGS',
  'ENABLE_PEG_PARSER',
  'DISABLE_PEG_PARSER',
  'ENABLE_PROFILING',
  'DISABLE_PROFILING',
  'QUERY',
  'QUERY_TABLE',
  'JSON_EXECUTE_SERIALIZED_SQL',
]);

/** The first refused function `sql` calls, by any name DuckDB reads as it (quoted, any case, qualified); or null. */
export function refusedCallIn(sql: string): string | null {
  const tokens = tokenize(sql, 'duckdb').filter((t) => t.type !== 'whitespace' && t.type !== 'comment');
  for (const [i, token] of tokens.entries()) {
    if (tokens[i + 1]?.text !== '(') continue;
    const name =
      token.type === 'quotedIdentifier' ? token.text.slice(1, -1).replaceAll('""', '"') : token.text;
    if (REFUSED_CALLS.has(name.toUpperCase())) return name.toLowerCase();
  }
  return null;
}
