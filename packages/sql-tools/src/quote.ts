import { suiteError } from '@suite/contracts';

import { rulesFor } from './dialects';
import type { SqlDialect } from './types';

/**
 * Quotes an identifier for the dialect, doubling any closing quote characters inside it: backticks for MySQL, MariaDB
 * and ClickHouse, brackets for SQL Server (`[a]]b]`), double quotes otherwise. Where a backslash escapes inside a
 * quoted name (ClickHouse), it is doubled too. It always quotes, as spec 02 §7.5 requires of generated SQL. No dialect
 * allows NUL in an identifier, so a name with one is refused.
 */
export function quoteIdentifier(name: string, dialect: SqlDialect): string {
  if (name.includes('\u0000'))
    throw suiteError('INVALID_INPUT', 'An identifier cannot contain a NUL character.');
  const { identifierQuote: open, identifierEscapes } = rulesFor(dialect);
  const close = open === '[' ? ']' : open;
  const escaped = identifierEscapes ? name.replaceAll('\\', '\\\\') : name;
  return open + escaped.replaceAll(close, close + close) + close;
}

// Names in generated SQL that a person reads (WP 1.10 item 5, moved here from @suite/sql-editor for WP 5.9): bare where
// the dialect allows, quoted where a bare name would be another one (spaces, a leading digit, other characters), would
// fold to a different case (anything but lower case on Postgres) or is a reserved word.

/** The name as it must be written: bare when that is safe, otherwise quoted for the dialect (`quoteIdentifier`). */
export function quoteName(name: string, dialect: SqlDialect): string {
  const rules = rulesFor(dialect);
  const bare = rules.bareName.test(name) && !rules.reservedWords.has(name.toLowerCase());
  return bare ? name : quoteIdentifier(name, dialect);
}

/** The quote that closes a quoted name starting with `open`, or null when `open` doesn't start one. */
const closeQuote = (open: string): string | null =>
  open === '[' ? ']' : open === '"' || open === '`' ? open : null;

/** A name's text without its quotes (`"a""b"` → `a"b`, `[a]]b]` → `a]b`); one still being typed keeps what it has. */
export function unquoteIdentifier(text: string): string {
  const close = closeQuote(text.charAt(0));
  if (close === null) return text;
  return text.slice(1, isClosedIdentifier(text) ? -1 : undefined).replaceAll(close + close, close);
}

/** Whether a quoted name (`"…"`, `` `…` ``, `[…]`) has its closing quote. A doubled closing quote is part of the name. */
export function isClosedIdentifier(text: string): boolean {
  const quote = closeQuote(text.charAt(0));
  if (quote === null) return false;
  let i = 1;
  while (i < text.length) {
    if (text.charAt(i) === quote) {
      if (text.charAt(i + 1) === quote) {
        i += 2;
        continue;
      }
      return i === text.length - 1;
    }
    i++;
  }
  return false;
}
