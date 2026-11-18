import type { SafetyReason } from '@suite/contracts';
import { splitStatements, type SqlDialect } from '@suite/sql-tools';

// The hand-off's SQL as the review shows it (deploy Phase 2 plan §3.8): the deploy plan's statements joined with `;\n`,
// split back with the connection's dialect (strings and comments keep their semicolons), and each flag put on the
// statement its index names. A flag past the last statement is left out.

export interface ReviewStatement {
  index: number;
  text: string;
  /** The classifier's reasons for this statement, each once, in the order they came. */
  reasons: SafetyReason[];
}

export function reviewStatements(
  sql: string,
  flags: readonly { statement: number; reason: SafetyReason }[],
  dialect: SqlDialect,
): ReviewStatement[] {
  const statements = splitStatements(sql, dialect).map((range, index): ReviewStatement => ({
    index,
    text: range.text,
    reasons: [],
  }));
  for (const { statement, reason } of flags) {
    const target = statements[statement];
    if (target && !target.reasons.includes(reason)) target.reasons.push(reason);
  }
  return statements;
}
