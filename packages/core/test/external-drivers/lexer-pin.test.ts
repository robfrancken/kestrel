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
      clickhouse: true,
    };
    expect(dialects.sort()).toEqual(Object.keys(all).sort());
  });

  it.each(dialects)(
    'lists only quote pairs the %s lexer reads as one name, a doubled close quote inside included',
    (dialect) => {
      // The core doubles a close quote inside a name, so a listed pair must read both ways as one name. A pair the
      // lexer reads but the table leaves out is safe (profiles just can't pick it): sql-tools ends a [...] name at its
      // first ], so [ is unlisted, and stays so until a contract PR lists it again after that is fixed.
      const oneName = (sql: string): boolean => {
        const tokens = tokenize(sql, dialect);
        return tokens.length === 1 && tokens[0]?.type === 'quotedIdentifier';
      };
      for (const open of LEXER_QUOTING[dialect].identifiers) {
        const close = PAIRS[open];
        for (const sql of [`${open}a b${close}`, `${open}a${close}${close}b${close}`])
          expect(oneName(sql), sql).toBe(true);
      }
    },
  );

  it.each(dialects)('agrees with the %s lexer on backslashes in strings', (dialect) => {
    // With backslash escapes the string is 'a\' x', and the text after it is a comment; without, it ends at a\.
    const tokens = tokenize("'a\\' x' -- y", dialect).filter((t) => t.type !== 'whitespace');
    const [first] = tokens;
    expect(first?.type).toBe('string');
    expect(first?.text === "'a\\' x'").toBe(LEXER_QUOTING[dialect].backslashEscapes);
  });
});
