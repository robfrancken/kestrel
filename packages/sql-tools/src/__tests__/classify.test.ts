import type { Classification, SafetyReason, StatementKind } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { classify, type SqlDialect } from '../index';

// Tests of the WP 0.2 placeholder classifier: first keyword plus the destructive checks of spec 02 §2.8. WP 1.4
// replaces it with its own table and corpus, and may change rows here (for example, `SELECT … INTO` becomes `ddl`
// on Postgres). The last test is an invariant every version must keep: nothing that writes is a read.
const c = (kind: StatementKind, reasons: SafetyReason[] = [], returnsRows = false): Classification => ({
  kind,
  destructive: reasons.some((reason) => reason !== 'unknownStatement'),
  reasons,
  returnsRows,
});

describe('classify', () => {
  // The classifier table is corpus cases (test/corpus/*/classify.cases.sql); these cover what the corpus can't.
  it.each<[string, Classification, SqlDialect?]>([
    ['  -- leading comment\n /* and another */ select 1', c('read', [], true)],
    ['-- only a comment', c('unknown', ['unknownStatement'])],
  ])('%s', (statement, expected, dialect = 'postgres') => {
    expect(classify(statement, dialect)).toEqual(expected);
  });

  it('never calls a data-modifying statement a read', () => {
    for (const statement of [
      'INSERT INTO t SELECT * FROM s',
      'UPDATE t SET a = 1',
      'DELETE FROM t',
      'MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE',
      'WITH x AS (UPDATE t SET a = 1 RETURNING *) SELECT * FROM x',
      'EXPLAIN ANALYZE UPDATE t SET a = 1',
      'SELECT * INTO new_table FROM t',
      'LOCK TABLE t',
    ]) {
      expect(classify(statement, 'postgres').kind, statement).not.toBe('read');
    }
  });
});
