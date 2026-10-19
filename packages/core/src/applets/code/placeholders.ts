import { tokenize, type SqlDialect, type Token } from '@suite/sql-tools';

// Query-lens design §4.3 and §6.1: where a captured query's values go. Laravel writes positional `?` placeholders; on
// Postgres, PDO reads `??` as an escaped `?` (the JSON operator). Shared by the inliner and binding redaction, so both
// read the same placeholders.

export interface Placeholders {
  tokens: Token[];
  /** Indexes into `tokens` of the positional placeholders, in order. */
  positional: number[];
  /** Indexes into `tokens` of each Postgres `??`'s first `?`; the token after it is the second. */
  escapes: number[];
  /** Whether a named or numbered parameter (`:id`, `$1`, `?1`) appears. */
  named: boolean;
}

/**
 * Whether the session may read `sql`'s strings, and so its placeholders, differently from sql-tools. sql-tools reads
 * backslashes one fixed way, but a MySQL or Postgres session reads them by its settings (NO_BACKSLASH_ESCAPES,
 * standard_conforming_strings), which can also change after the dialect read them: a backslash in the SQL could move
 * where the session thinks a string ends. SQLite never treats a backslash as an escape.
 */
export const backslashAmbiguous = (sql: string, dialect: SqlDialect): boolean =>
  dialect !== 'sqlite' && sql.includes('\\');

/** A Laravel driver name as a sql-tools dialect. */
export function driverDialect(driver: string | undefined): SqlDialect {
  switch (driver) {
    case 'pgsql':
      return 'postgres';
    case 'mysql':
    case 'mariadb':
    case 'sqlite':
      return driver;
    default:
      return 'generic';
  }
}

const isWord = (token: Token | undefined): boolean =>
  token?.type === 'identifier' || token?.type === 'keyword';

export function findPlaceholders(sql: string, dialect: SqlDialect): Placeholders {
  const tokens = tokenize(sql, dialect);
  const found: Placeholders = { tokens, positional: [], escapes: [], named: false };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] as Token;
    // Postgres and MySQL have no `:name` parameter token: a colon right before a word is one.
    if (token.text === ':' && isWord(tokens[i + 1])) found.named = true;
    if (token.type !== 'parameter') continue;
    if (token.text !== '?') {
      found.named = true;
      continue;
    }
    const next = tokens[i + 1];
    if (dialect === 'postgres' && next?.type === 'parameter' && next.text === '?') {
      found.escapes.push(i);
      i++;
      continue;
    }
    found.positional.push(i);
  }
  return found;
}
