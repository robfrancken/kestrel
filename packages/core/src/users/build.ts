import { suiteError, type SecurityOperation } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';

import { passwordsOf } from './redact';

// A batch's statements (WP 5.11 plan §2.4): the dialect's, in order, each with the index of its operation. The core
// checks what the driver promised: no password in display text or a warning, since both reach the preview, the
// confirmation and the console log. More than SECURITY_STATEMENTS_MAX statements are refused.

export const SECURITY_STATEMENTS_MAX = 5000;

export interface BuiltStatement {
  /** What runs: it may hold a password, a verifier or a hash, so it never leaves the core. */
  sql: string;
  /** What anyone sees: the same statement with every password masked. */
  display: string;
  operation: number;
}

const leaked = () =>
  suiteError('INTERNAL', 'The database driver showed a password in its preview of these changes.');

export function buildSecurity(
  dialect: Dialect,
  ops: readonly SecurityOperation[],
): { statements: BuiltStatement[]; warnings: string[] } {
  if (!dialect.security) throw suiteError('INTERNAL', 'The database driver writes no account statements.');
  // As redaction does, passwords shorter than four characters aren't looked for.
  const passwords = passwordsOf(ops).filter((password) => password.length >= 4);
  const shows = (text: string): boolean => passwords.some((password) => text.includes(password));
  const statements: BuiltStatement[] = [];
  const warnings = new Set<string>();
  for (const [operation, op] of ops.entries()) {
    const built = dialect.security(op);
    for (const statement of built.statements) {
      if (shows(statement.display)) throw leaked();
      statements.push({ ...statement, operation });
    }
    for (const warning of built.warnings) {
      if (shows(warning)) throw leaked();
      warnings.add(warning);
    }
    if (statements.length > SECURITY_STATEMENTS_MAX)
      throw suiteError(
        'INVALID_INPUT',
        `These changes make more than ${SECURITY_STATEMENTS_MAX} statements.`,
        {
          hint: 'Apply them in smaller batches.',
          data: { reason: 'tooManyStatements' },
        },
      );
  }
  return { statements, warnings: [...warnings] };
}
