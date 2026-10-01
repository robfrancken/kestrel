import type { SqlDialect } from './types';

/** Quotes an identifier for the dialect, doubling any quote characters inside it. */
export function quoteIdentifier(name: string, dialect: SqlDialect): string {
  const quote = dialect === 'mysql' || dialect === 'mariadb' ? '`' : '"';
  return quote + name.replaceAll(quote, quote + quote) + quote;
}
