/** An offset in `sql` as the editor's 1-based line and column (`SuiteError.position`). */
export function positionIn(sql: string, offset: number): { offset: number; line: number; column: number } {
  const before = sql.slice(0, offset);
  return { offset, line: before.split('\n').length, column: offset - before.lastIndexOf('\n') };
}
