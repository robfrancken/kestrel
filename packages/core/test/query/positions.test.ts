import { suiteError, toPlainSuiteError } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { toEditorPosition } from '../../src/runtime/query/positions';

// Error positions (spec 02 §3): statement-relative → submitted text → editor, via sqlOffset. Offsets and columns are
// UTF-16 code units, as the editor counts them.

const error = (offset: number) =>
  toPlainSuiteError(
    suiteError('QUERY_ERROR', 'syntax error', { position: { offset, line: 1, column: offset + 1 } }),
  );

describe('toEditorPosition', () => {
  it('adds the statement start and sqlOffset to the offset, and counts line and column in the submitted text', () => {
    const sql = 'SELECT 1;\nSELEC 2';
    const mapped = toEditorPosition(error(0), { sql, sqlOffset: 100, statementStart: 10, statementEnd: 17 });
    expect(mapped.position).toEqual({ offset: 110, line: 2, column: 1 });
  });

  it('keeps an error without a position as it is', () => {
    const plain = toPlainSuiteError(suiteError('QUERY_ERROR', 'no position'));
    expect(toEditorPosition(plain, { sql: 'x', sqlOffset: 5, statementStart: 0, statementEnd: 1 })).toEqual(
      plain,
    );
  });

  it('counts multi-byte text before the statement in code units', () => {
    const sql = "SELECT '😀 é';\n  SELEC 2";
    const start = sql.indexOf('SELEC 2');
    const mapped = toEditorPosition(error(0), {
      sql,
      sqlOffset: 3,
      statementStart: start,
      statementEnd: sql.length,
    });
    expect(mapped.position).toEqual({ offset: 3 + start, line: 2, column: 3 });
    expect(sql.slice(mapped.position!.offset - 3)).toBe('SELEC 2');
  });

  it('counts columns after multi-byte text on the same line in code units', () => {
    const sql = "SELECT '😀', x FROM";
    const at = sql.indexOf('x');
    const mapped = toEditorPosition(error(at), {
      sql,
      sqlOffset: 0,
      statementStart: 0,
      statementEnd: sql.length,
    });
    expect(mapped.position).toEqual({ offset: at, line: 1, column: at + 1 });
  });

  it('clamps a position past the end of the statement to its end', () => {
    const mapped = toEditorPosition(error(999), {
      sql: 'SELEC',
      sqlOffset: 0,
      statementStart: 0,
      statementEnd: 5,
    });
    expect(mapped.position).toEqual({ offset: 5, line: 1, column: 6 });
  });
});
