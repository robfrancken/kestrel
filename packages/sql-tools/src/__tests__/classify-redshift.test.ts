import type { Classification, SafetyReason, StatementKind } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { classify, findParameters, quoteName, splitStatements } from '../index';

// WP 5.6 PR 2 (PGC-5, approval change 5): Redshift reads a backslash in a plain string as an escape (Q8), which is
// how it splits. Its classifier also lexes each batch as Postgres does, without backslash escapes: where the readings
// disagree on where a statement ends or what it is, the batch is unknown and destructive (`ambiguousSql`).
const c = (kind: StatementKind, reasons: SafetyReason[] = [], returnsRows = false): Classification => ({
  kind,
  destructive: reasons.some((reason) => reason !== 'unknownStatement'),
  reasons,
  returnsRows,
});
const UNKNOWN: SafetyReason[] = ['unknownStatement'];
const AMBIGUOUS: SafetyReason[] = ['unknownStatement', 'ambiguousSql'];
const DELETES: SafetyReason[] = ['missingWhere', 'deleteAll'];

describe('Redshift backslashes, read both ways', () => {
  it.each<[string, Classification]>([
    // The review focus's payload: two statements as Redshift reads it, one as Postgres does.
    ["SELECT 'a\\' || '; DELETE FROM t; --'", c('unknown', [...DELETES, ...AMBIGUOUS], true)],
    // Its first piece, as the gate sees it: the Postgres reading leaves its last string open.
    ["SELECT 'a\\' || '", c('unknown', AMBIGUOUS, true)],
    // The other way round: one statement as Redshift reads it, two as Postgres does. The DELETE is never a read.
    ["SELECT '\\'; DELETE FROM t; --'", c('unknown', [...DELETES, ...AMBIGUOUS], true)],
    // A comment that only one reading has.
    ["SELECT 'a\\' -- ', nextval('s')", c('unknown', AMBIGUOUS, true)],
    ["SELECT 'it\\'s'", c('unknown', AMBIGUOUS, true)],
    // The readings disagree on a string's content, not on where it ends: nothing is ambiguous.
    ["SELECT 'a\\\\b'", c('read', [], true)],
    // A value written with its quotes and backslashes doubled ends in the same place either way.
    ["SELECT 'a\\\\''b'", c('read', [], true)],
    // A reading with neither escapes nor E strings ends E'\' at its second quote (security review of #438).
    ["SELECT E'\\'', 'x'", c('unknown', ['unknownStatement', 'ambiguousSql'], true)],
    ['SELECT 1; DELETE FROM t WHERE id = 1', c('write', [], true)],
    ["SELECT 'a\\\\'; DELETE FROM t", c('write', DELETES, true)],
    // Dollar quotes have no escapes in either reading.
    ["CREATE PROCEDURE p() AS $$ BEGIN DELETE FROM t WHERE x = '\\'; END; $$ LANGUAGE plpgsql", c('ddl')],
    // The Postgres rules' statement sources only make Redshift stricter.
    ['SELECT * FROM [DELETE FROM t RETURNING id]', c('write', DELETES, true)],
  ])('%s', (sql, expected) => {
    expect(classify(sql, 'redshift')).toEqual(expected);
  });

  it('marks a batch ambiguous when the readings agree on its statements but not on what one is', () => {
    // Redshift: one string, so a read; Postgres: a call between two strings, so unknown. Both end at `u`.
    const sql = "SELECT 'x\\', nextval(1), \\'y' FROM u";
    expect(splitStatements(sql, 'redshift')).toEqual(splitStatements(sql, 'postgres'));
    expect(classify(sql, 'postgres')).toEqual(c('unknown', UNKNOWN));
    expect(classify(sql, 'redshift')).toEqual(c('unknown', AMBIGUOUS, true));
  });

  it('classifies the same text without ambiguity under postgres', () => {
    expect(classify("SELECT 'a\\' || '; DELETE FROM t; --'", 'postgres')).toEqual(c('read', [], true));
  });
});

describe('Redshift UNLOAD, COPY and system functions', () => {
  it.each<[string, Classification]>([
    ["UNLOAD ('select 1') TO 's3://b/p' IAM_ROLE 'arn:x'", c('unknown', UNKNOWN)],
    // CLEANPATH and ALLOWOVERWRITE delete S3 objects.
    ["UNLOAD ('select 1') TO 's3://b/p' IAM_ROLE 'arn:x' CLEANPATH", c('unknown', [...UNKNOWN, 'dataLoss'])],
    [
      "unload ('select 1') to 's3://b/p' iam_role 'arn:x' allowoverwrite",
      c('unknown', [...UNKNOWN, 'dataLoss']),
    ],
    ["UNLOAD ('select ''CLEANPATH''') TO 's3://b/p' IAM_ROLE 'arn:x'", c('unknown', UNKNOWN)],
    ["COPY t FROM 's3://b/p' IAM_ROLE 'arn:x'", c('unknown', UNKNOWN)],
    ['COPY t TO STDOUT', c('unknown', UNKNOWN)],
    ['SELECT pg_terminate_backend(42)', c('unknown', UNKNOWN)],
    ['SELECT pg_cancel_backend(42)', c('unknown', UNKNOWN)],
    ["SELECT change_query_priority(42, 'high')", c('unknown', UNKNOWN)],
    ["SELECT change_session_priority(42, 'high')", c('unknown', UNKNOWN)],
    ["SELECT change_user_priority('u', 'high')", c('unknown', UNKNOWN)],
  ])('%s', (sql, expected) => {
    expect(classify(sql, 'redshift')).toEqual(expected);
  });

  it('gives dataLoss to no UNLOAD under postgres', () => {
    expect(classify("UNLOAD ('select 1') TO 's3://b/p' CLEANPATH", 'postgres')).toEqual(
      c('unknown', UNKNOWN),
    );
  });

  it('reads ? as a parameter: Redshift has no jsonb operators', () => {
    expect(findParameters("SELECT data ? 'k' FROM t", 'redshift').map((p) => p.text)).toEqual(['?']);
  });

  it("quotes Redshift's reserved words", () => {
    for (const name of ['delta', 'encode', 'allowoverwrite', 'tag', 'select'])
      expect(quoteName(name, 'redshift'), name).toBe(`"${name}"`);
    expect(quoteName('delta', 'postgres')).toBe('delta');
  });
});
