import type { Classification, SafetyReason, StatementKind } from '@freetable/contracts';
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
  it.each<[string, Classification, SqlDialect?]>([
    ['SELECT * FROM users', c('read', [], true)],
    ['  -- leading comment\n /* and another */ select 1', c('read', [], true)],
    ['(SELECT 1) UNION (SELECT 2)', c('read', [], true)],
    ['VALUES (1), (2)', c('read', [], true)],
    ['SHOW TABLES', c('read', [], true), 'mysql'],
    ['DESCRIBE users', c('read', [], true), 'mysql'],
    ['EXPLAIN SELECT 1', c('read', [], true)],
    ['EXPLAIN DELETE FROM t', c('read', [], true)],
    ['EXPLAIN ANALYZE DELETE FROM t', c('write', [], true)],
    ['WITH x AS (SELECT 1) SELECT * FROM x', c('read', [], true)],
    ['WITH gone AS (DELETE FROM t WHERE a = 1 RETURNING *) SELECT * FROM gone', c('write', [], true)],
    ['PRAGMA table_info(users)', c('read', [], true), 'sqlite'],
    ['PRAGMA foreign_keys = ON', c('session'), 'sqlite'],
    ['PRAGMA query_only = OFF', c('session', ['disablesReadOnly']), 'sqlite'],
    ['SET search_path TO app', c('session')],
    ['SET default_transaction_read_only = off', c('session', ['disablesReadOnly'])],
    ["SET default_transaction_read_only TO 'false'", c('session', ['disablesReadOnly'])],
    ['SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE', c('session', ['disablesReadOnly'])],
    ['SET SESSION TRANSACTION READ WRITE', c('session', ['disablesReadOnly']), 'mysql'],
    ['SET @@session.transaction_read_only = 0', c('session', ['disablesReadOnly']), 'mysql'],
    ['USE shop', c('session'), 'mysql'],
    ['BEGIN', c('transaction')],
    ['START TRANSACTION READ WRITE', c('transaction', ['disablesReadOnly']), 'mysql'],
    ['COMMIT', c('transaction')],
    ['ROLLBACK TO SAVEPOINT a', c('transaction')],
    ['CREATE TABLE t (a int)', c('ddl')],
    ['ALTER TABLE t ADD COLUMN b int', c('ddl')],
    ['ALTER TABLE t DROP COLUMN b', c('ddl', ['alterDrop'])],
    ['DROP TABLE t', c('ddl', ['drop'])],
    ['TRUNCATE t', c('ddl', ['truncate'])],
    ['GRANT SELECT ON t TO bob', c('ddl')],
    ['INSERT INTO t VALUES (1)', c('write')],
    ['INSERT INTO t VALUES (1) RETURNING id', c('write', [], true)],
    ['UPDATE t SET a = 1 WHERE id = 2', c('write')],
    ['UPDATE t SET a = 1', c('write', ['missingWhere'])],
    // A WHERE that belongs to a subquery doesn't satisfy the statement's own WHERE (only a depth-0 WHERE counts).
    ['UPDATE t SET a = (SELECT max(x) FROM s WHERE s.k = 1)', c('write', ['missingWhere'])],
    ['DELETE FROM t WHERE id = 2', c('write')],
    ['DELETE FROM t', c('write', ['missingWhere', 'deleteAll'])],
    // A commented-out WHERE must not count (comments are dropped before classification runs).
    ['DELETE FROM t -- WHERE id = 1', c('write', ['missingWhere', 'deleteAll'])],
    // Known false negative (documented in classify.ts's header and in the README): a modifying CTE is classified by
    // its leading keyword, and its inner DELETE/UPDATE — at paren depth 1, inside the CTE body — is not examined.
    // WP 1.4 must confront this, not WP 1.6/2.6 silently trusting `destructive: false` here.
    ['WITH g AS (DELETE FROM t RETURNING *) SELECT * FROM g', c('write', [], true)],
    // But a DELETE/UPDATE that is itself the depth-0 statement (after, not inside, the CTE) is examined.
    ['WITH recent AS (SELECT id FROM t) DELETE FROM t', c('write', ['missingWhere', 'deleteAll'])],
    [
      'WITH recent AS (SELECT id FROM t) UPDATE t SET flag = true WHERE id IN (SELECT id FROM recent)',
      c('write'),
    ],
    ["COPY t FROM '/tmp/t.csv'", c('write')],
    ['VACUUM', c('write'), 'sqlite'],
    ['REPLACE INTO t VALUES (1)', c('write'), 'mysql'],
    ['CALL refresh_all()', c('unknown', ['unknownStatement'])],
    ['DO $$ BEGIN END $$', c('unknown', ['unknownStatement'])],
    ['SELECT * INTO backup FROM t', c('unknown', ['unknownStatement'])],
    ['frobnicate the database', c('unknown', ['unknownStatement'])],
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
