import { quoteIdentifier, tokenize, type SqlDialect } from '@suite/sql-tools';

import { names, qualifies } from './tokens';

// Retargeting (WP 5.12 §2.4): source DDL names its own schema (Postgres) or database (MySQL). For another target
// scope, every name token equal to the source qualifier and followed by `.` becomes the target's. Strings and comments
// are never rewritten; when a string still mentions the source, the script warns.

const PLAIN = /^[a-z_][a-z0-9_]*$/;

/** `to` written like `written`: in the same quotes when it was quoted, plain when it can be. */
function spell(to: string, written: string, dialect: SqlDialect): string {
  const quoted = /^["`[]/.test(written);
  if (!quoted && PLAIN.test(to)) return to;
  if (quoted && written.startsWith('"') && dialect !== 'mysql' && dialect !== 'mariadb')
    return `"${to.replaceAll('"', '""')}"`;
  return quoteIdentifier(to, dialect);
}

export function retarget(
  ddl: string,
  from: string | null,
  to: string | null,
  dialect: SqlDialect,
): { sql: string; bodyMentions: boolean } {
  if (from === null || to === null || from === to) return { sql: ddl, bodyMentions: false };
  const tokens = tokenize(ddl, dialect);
  let sql = '';
  let bodyMentions = false;
  tokens.forEach((token, i) => {
    if (names(token, from) && qualifies(tokens, i)) sql += spell(to, token.text, dialect);
    else {
      if ((token.type === 'string' || token.type === 'comment') && token.text.includes(`${from}.`))
        bodyMentions = true;
      sql += token.text;
    }
  });
  return { sql, bodyMentions };
}

/**
 * A column default retargeted, regclass strings included: `nextval('app.x_seq'::regclass)` names its sequence in a
 * string, and a default is an expression of the table's own, never a body.
 */
export function retargetDefault(
  text: string,
  from: string | null,
  to: string | null,
  dialect: SqlDialect,
): string {
  if (from === null || to === null || from === to) return text;
  const { sql } = retarget(text, from, to, dialect);
  return tokenize(sql, dialect)
    .map((token) => {
      if (token.type !== 'string') return token.text;
      for (const prefix of [`'${from}.`, `'"${from}".`])
        if (token.text.startsWith(prefix)) {
          // Inside a string literal: its quote is doubled.
          const name = spell(to, prefix.slice(1, -1), dialect).replaceAll("'", "''");
          return `'${name}.${token.text.slice(prefix.length)}`;
        }
      return token.text;
    })
    .join('');
}
