import { suiteError } from '@suite/contracts';
import { classify, statementsIn, tokenize } from '@suite/sql-tools';

// A read-only session's check before sending (WP 5.3 plan §2.12, Q8). SQL Server has no read-only session, so the
// session also runs what passes inside a transaction it rolls back (session.ts); a transaction statement inside a
// batch would end that transaction, so only a batch of transaction control alone may hold one. The settings that make
// the server compile batches instead of running them would stop it running that rollback, so they are refused too.

const ALLOWED = new Set(['read', 'session', 'transaction']);
/** SET options under which the server runs nothing: the session's BEGIN and ROLLBACK included. */
const NOT_RUNNING = new Set([
  'NOEXEC',
  'PARSEONLY',
  'FMTONLY',
  'SHOWPLAN_TEXT',
  'SHOWPLAN_ALL',
  'SHOWPLAN_XML',
]);

/** Whether a statement is a SET of an option that stops the server running batches. */
function stopsRunning(statement: string): boolean {
  const words = tokenize(statement, 'sqlserver')
    .filter((token) => token.type === 'keyword' || token.type === 'identifier')
    .map((token) => token.text.toUpperCase());
  return words[0] === 'SET' && words.some((word) => NOT_RUNNING.has(word));
}

const violation = (hint: string) =>
  suiteError('READ_ONLY_VIOLATION', 'This connection is read-only', { hint });

/**
 * What in a batch bears on a rollback around it: how many statements it holds, how many of them control a
 * transaction, and whether one sets an option under which the server runs nothing, that rollback included.
 */
export function transactionControl(sql: string): {
  statements: number;
  transactions: number;
  stopsRunning: boolean;
} {
  const statements = statementsIn(sql, 'sqlserver');
  // Among other statements a bare BEGIN opens a block, as the classifier reads the batch.
  const transactions = statements.filter(
    (statement) =>
      (statements.length === 1 || !/^BEGIN$/i.test(statement)) &&
      classify(statement, 'sqlserver').kind === 'transaction',
  ).length;
  return { statements: statements.length, transactions, stopsRunning: statements.some(stopsRunning) };
}

/**
 * READ_ONLY_VIOLATION unless the batch only reads, changes session settings or controls a transaction. Answers
 * `transaction` for a batch of transaction control alone, which runs as it is, and `wrap` for any other.
 */
export function assertReadOnlyAllowed(sql: string): 'wrap' | 'transaction' {
  if (!ALLOWED.has(classify(sql, 'sqlserver').kind))
    throw violation("Change the connection's safe mode to run statements that write.");
  const { statements, transactions, stopsRunning } = transactionControl(sql);
  if (stopsRunning)
    throw violation(
      'NOEXEC, PARSEONLY, FMTONLY and SHOWPLAN would stop this connection undoing what a batch writes.',
    );
  if (transactions === 0) return 'wrap';
  if (transactions === statements) return 'transaction';
  throw violation(
    'Run COMMIT, ROLLBACK and BEGIN TRANSACTION in a batch of their own: put GO before and after them.',
  );
}
