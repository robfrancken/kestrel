import { suiteError } from '@suite/contracts';
import { classify, statementsIn } from '@suite/sql-tools';

// A read-only session's check before sending (WP 5.3 plan §2.12, Q8). SQL Server has no read-only session, so the
// session also runs what passes inside a transaction it rolls back (session.ts); a transaction statement inside a
// batch would end that transaction, so only a batch of transaction control alone may hold one.

const ALLOWED = new Set(['read', 'session', 'transaction']);

const violation = (hint: string) =>
  suiteError('READ_ONLY_VIOLATION', 'This connection is read-only', { hint });

/** How many statements the batch holds, and how many of them control a transaction. */
export function transactionControl(sql: string): { statements: number; transactions: number } {
  const statements = statementsIn(sql, 'sqlserver');
  // Among other statements a bare BEGIN opens a block, as the classifier reads the batch.
  const transactions = statements.filter(
    (statement) =>
      (statements.length === 1 || !/^BEGIN$/i.test(statement)) &&
      classify(statement, 'sqlserver').kind === 'transaction',
  ).length;
  return { statements: statements.length, transactions };
}

/**
 * READ_ONLY_VIOLATION unless the batch only reads, changes session settings or controls a transaction. Answers
 * `transaction` for a batch of transaction control alone, which runs as it is, and `wrap` for any other.
 */
export function assertReadOnlyAllowed(sql: string): 'wrap' | 'transaction' {
  if (!ALLOWED.has(classify(sql, 'sqlserver').kind))
    throw violation("Change the connection's safe mode to run statements that write.");
  const { statements, transactions } = transactionControl(sql);
  if (transactions === 0) return 'wrap';
  if (transactions === statements) return 'transaction';
  throw violation(
    'Run COMMIT, ROLLBACK and BEGIN TRANSACTION in a batch of their own: put GO before and after them.',
  );
}
