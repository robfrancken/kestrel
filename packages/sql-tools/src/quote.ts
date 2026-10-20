import { suiteError } from '@suite/contracts';

import { rulesFor } from './dialects';
import type { SqlDialect } from './types';

/**
 * Quotes an identifier for the dialect, doubling any quote characters inside it: backticks for MySQL and MariaDB,
 * double quotes otherwise. It always quotes, as spec 02 §7.5 requires of generated SQL. No dialect allows NUL in an
 * identifier, so a name with one is refused.
 */
export function quoteIdentifier(name: string, dialect: SqlDialect): string {
  if (name.includes('\u0000'))
    throw suiteError('INVALID_INPUT', 'An identifier cannot contain a NUL character.');
  const quote = rulesFor(dialect).identifierQuote;
  return quote + name.replaceAll(quote, quote + quote) + quote;
}
