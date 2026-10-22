import { classify } from '@suite/sql-tools';

/**
 * Whether `sql` only reads or controls a transaction (plan §2.11): what a read-only session sends, and what a
 * read-only token lets through.
 */
export function onlyReads(sql: string): boolean {
  const { kind } = classify(sql, 'sqlite');
  return kind === 'read' || kind === 'transaction';
}
