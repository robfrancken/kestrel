import { tokenize, type Token } from '@suite/sql-tools';

// The command a statement runs (`ExecuteResult.command`, WP 1.3 item 3), worked out on the main thread because the
// worker may not import workspace packages at runtime.

/** Object kinds that CREATE, DROP and ALTER name after their modifiers (UNIQUE, TEMP, VIRTUAL…). */
const OBJECTS = new Set(['TABLE', 'INDEX', 'VIEW', 'TRIGGER']);
const NAMED = new Set(['CREATE', 'DROP', 'ALTER']);
/** The statements a WITH clause can lead into. */
const AFTER_WITH = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'VALUES']);

const words = (sql: string): Token[] =>
  tokenize(sql, 'sqlite').filter((t) => t.type !== 'whitespace' && t.type !== 'comment');

/** 'INSERT', 'CREATE TABLE', … or null for a statement with no keyword. */
export function commandOf(sql: string): string | null {
  const tokens = words(sql);
  const first = tokens[0];
  if (!first || (first.type !== 'keyword' && first.type !== 'identifier')) return null;
  const verb = first.text.toUpperCase();
  if (NAMED.has(verb)) {
    const object = tokens.slice(1, 5).find((t) => OBJECTS.has(t.text.toUpperCase()));
    return object ? `${verb} ${object.text.toUpperCase()}` : verb;
  }
  if (verb === 'WITH') {
    // The main statement is the first of its verbs outside the CTEs' parentheses.
    let depth = 0;
    for (const token of tokens.slice(1)) {
      if (token.text === '(') depth++;
      else if (token.text === ')') depth--;
      else if (depth === 0 && AFTER_WITH.has(token.text.toUpperCase())) return token.text.toUpperCase();
    }
  }
  return verb;
}
