import type { SuiteError } from '@suite/contracts';

// Error positions (spec 02 §3): a driver reports where in the statement it failed; the editor wants the place in its
// document. Offsets and columns are UTF-16 code units, as JavaScript strings and the editor count them.

export interface PositionContext {
  /** The submitted text (`query.run`'s `sql`). */
  sql: string;
  /** Where `sql` starts in the editor document. */
  sqlOffset: number;
  /** The statement's range in `sql`. */
  statementStart: number;
  statementEnd: number;
}

/** 1-based line and column of `offset` in `text`. */
function lineColumn(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, offset);
  return { line: before.split('\n').length, column: offset - before.lastIndexOf('\n') };
}

/** Moves a statement-relative position into editor coordinates; line and column count from the submitted text. */
export function toEditorPosition(error: SuiteError, at: PositionContext): SuiteError {
  if (!error.position) return error;
  const relative = Math.max(0, Math.min(error.position.offset, at.statementEnd - at.statementStart));
  const absolute = at.statementStart + relative;
  return { ...error, position: { offset: at.sqlOffset + absolute, ...lineColumn(at.sql, absolute) } };
}
