import { LEXER_QUOTING, type DialectProfile } from '@suite/driver-api/protocol';
import { tokenize, type SqlDialect } from '@suite/sql-tools';
import { describe, expect, it } from 'vitest';

// WP 5.1 §3.5 item 5: driver-api can't import sql-tools, so its LEXER_QUOTING table is a copy of how each lexer reads
// quoted names and backslashes. This pins the copy to the lexer, dialect by dialect, so a profile the schema accepts
// always quotes the way the gate reads.

const PAIRS: Record<DialectProfile['identifier']['open'], string> = { '"': '"', '`': '`', '[': ']' };

const dialects = Object.keys(LEXER_QUOTING) as SqlDialect[];

describe('LEXER_QUOTING', () => {
  it('covers every sql-tools dialect', () => {
    const all: Record<SqlDialect, true> = {
      postgres: true,
      mysql: true,
      mariadb: true,
      sqlite: true,
      generic: true,
      duckdb: true,
      sqlserver: true,
      cockroachdb: true,
      redshift: true,
    };
    expect(dialects.sort()).toEqual(Object.keys(all).sort());
  });

  it.each(dialects)('agrees with the %s lexer on quoted names', (dialect) => {
    const listed = LEXER_QUOTING[dialect].identifiers;
    for (const [open, close] of Object.entries(PAIRS)) {
      const tokens = tokenize(`${open}a b${close}`, dialect);
      const quoted = tokens.length === 1 && tokens[0]?.type === 'quotedIdentifier';
      expect(quoted, `${open}…${close}`).toBe(listed.includes(open as keyof typeof PAIRS));
    }
  });

  it.each(dialects)('agrees with the %s lexer on backslashes in strings', (dialect) => {
    // With backslash escapes the string is 'a\' x', and the text after it is a comment; without, it ends at a\.
    const tokens = tokenize("'a\\' x' -- y", dialect).filter((t) => t.type !== 'whitespace');
    const [first] = tokens;
    expect(first?.type).toBe('string');
    expect(first?.text === "'a\\' x'").toBe(LEXER_QUOTING[dialect].backslashEscapes);
  });
});
