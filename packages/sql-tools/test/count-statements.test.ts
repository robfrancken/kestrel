import { describe, expect, it } from 'vitest';

import { countStatements, splitStatements } from '../src';
import { significant, tokenize } from '../src/tokenize';
import { loadCorpus } from './corpus';

// WP 5.3 PR 2 (§2.18): with GO batches, `splitStatements` returns batches, not statements, so callers that count
// statements (smoke checks, startup SQL, the MCP bridge) count what `classify` finds instead.

describe('countStatements', () => {
  it('counts the statements inside a T-SQL batch, with or without semicolons', () => {
    expect(countStatements('SELECT 1; DELETE FROM t', 'sqlserver')).toBe(2);
    expect(countStatements('SELECT 1 DELETE FROM t', 'sqlserver')).toBe(2);
    expect(countStatements('DECLARE @id int = 2 SELECT * FROM t WHERE id = @id', 'sqlserver')).toBe(2);
  });

  it('counts the statements of every batch', () => {
    expect(countStatements('SELECT 1\nGO\nSELECT 2 SELECT 3\nGO', 'sqlserver')).toBe(3);
  });

  it('counts a procedure and its body as one statement', () => {
    expect(countStatements('CREATE PROCEDURE p AS SELECT 1; SELECT 2', 'sqlserver')).toBe(1);
  });

  it('counts nothing in blank text or comments', () => {
    expect(countStatements('', 'sqlserver')).toBe(0);
    expect(countStatements('  -- nothing\n/* here */', 'sqlserver')).toBe(0);
    expect(countStatements(' ; -- nothing\n;', 'postgres')).toBe(0);
  });

  it('counts a batch of 100,000 tokens without overflowing the stack (review of #431)', () => {
    const sql = `SELECT ${'1,'.repeat(100_000)}1`;
    expect(sql.length).toBeGreaterThan(200_000);
    expect(countStatements(sql, 'sqlserver')).toBe(1);
  });

  it("equals the count of non-empty splitStatements pieces for every other dialect's corpus", () => {
    const corpus = loadCorpus().filter((item) => item.dialect !== 'sqlserver');
    expect(corpus.length).toBeGreaterThan(300);
    for (const item of corpus) {
      const pieces = splitStatements(item.sql, item.dialect).filter(
        (range) => significant(tokenize(range.text, item.dialect)).length > 0,
      );
      expect(countStatements(item.sql, item.dialect), item.id).toBe(pieces.length);
    }
  });
});
