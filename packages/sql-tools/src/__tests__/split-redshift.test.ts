import { describe, expect, it } from 'vitest';

import { createStatementStream, splitStatements, tokenize } from '../index';

// WP 5.6 PR 2 (Q8): Redshift splits as it reads a backslash in a plain string, as an escape. `E'…'` doesn't exist
// there, so `E` is a word and the string after it follows the same rule.
const texts = (sql: string, dialect: 'redshift' | 'postgres' = 'redshift') =>
  splitStatements(sql, dialect).map((range) => range.text);

describe('Redshift splitting', () => {
  it('ends a string only at a quote no backslash escapes, as Redshift reads it', () => {
    const sql = "SELECT 'a\\' || '; DELETE FROM t; --'";
    expect(texts(sql)).toEqual(["SELECT 'a\\' || '", 'DELETE FROM t']);
    expect(texts(sql, 'postgres')).toEqual([sql]);
    expect(texts("SELECT 'it\\'s'; SELECT 2")).toEqual(["SELECT 'it\\'s'", 'SELECT 2']);
    expect(texts("SELECT '\\\\'; SELECT 2")).toEqual(["SELECT '\\\\'", 'SELECT 2']);
    expect(texts("SELECT E'\\''; SELECT 2")).toEqual(["SELECT E'\\''", 'SELECT 2']);
  });

  it('keeps a $$ … ; … $$ procedure body in one statement', () => {
    const body =
      "CREATE PROCEDURE p() AS $$\nBEGIN\n  DELETE FROM t WHERE x = '\\';\nEND;\n$$ LANGUAGE plpgsql";
    expect(texts(`${body};\nCALL p()`)).toEqual([body, 'CALL p()']);
  });

  it('streams in chunks as it splits in one go', () => {
    const sql = "SELECT 'a\\'; b'; SELECT E'\\\\'; SELECT 'c\\\\'; SELECT 3";
    expect(texts(sql)).toEqual(["SELECT 'a\\'; b'", "SELECT E'\\\\'", "SELECT 'c\\\\'", 'SELECT 3']);
    for (let size = 1; size <= sql.length; size++) {
      const stream = createStatementStream('redshift');
      const out = [];
      for (let at = 0; at < sql.length; at += size) out.push(...stream.push(sql.slice(at, at + size)));
      out.push(...stream.end());
      expect(out, `chunks of ${size}`).toEqual(splitStatements(sql, 'redshift'));
    }
  });

  it("reads E'…' as a word and a string", () => {
    expect(tokenize("E'x'", 'redshift').map(({ type, text }) => ({ type, text }))).toEqual([
      { type: 'identifier', text: 'E' },
      { type: 'string', text: "'x'" },
    ]);
  });
});
