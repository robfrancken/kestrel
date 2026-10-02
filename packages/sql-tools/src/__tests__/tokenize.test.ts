import { describe, expect, it } from 'vitest';

import { tokenize, type SqlDialect, type Token } from '../index';

// Tests of the WP 0.2 placeholder. WP 1.4 owns this package and may rewrite them; the API pins live in api.test.ts.

const typed = (sql: string, dialect: SqlDialect = 'postgres'): [Token['type'], string][] =>
  tokenize(sql, dialect)
    .filter((token) => token.type !== 'whitespace')
    .map((token) => [token.type, token.text]);

describe('tokenize', () => {
  it.each<[SqlDialect, string]>([
    [
      'postgres',
      'SELECT a.b, "Quoted""Name", $1, E\'x\\\'y\', $tag$ body $tag$ FROM t WHERE x::int >= 2.5e3; -- end',
    ],
    ['mysql', "SELECT `a``b`, 'it\\'s', \"str\", @v, @@session.sql_mode, ? # comment\n/* block */"],
    ['sqlite', 'SELECT [col], :name, @name, $name, ?1 FROM t'],
    ['generic', 'SELECT ünïcödé, 😀 FROM t'],
  ])('covers the input exactly, with no gaps or overlaps (%s)', (dialect, sql) => {
    const tokens = tokenize(sql, dialect);
    expect(tokens.map((token) => token.text).join('')).toBe(sql);
    tokens.forEach((token, index) => {
      expect(token.text).toBe(sql.slice(token.start, token.end));
      expect(token.start).toBe(index === 0 ? 0 : tokens[index - 1]?.end);
    });
  });

  it('recognises the main token types', () => {
    expect(typed('SELECT a, "B" FROM t WHERE c = $1 AND d = \'x\' -- note')).toEqual([
      ['keyword', 'SELECT'],
      ['identifier', 'a'],
      ['punctuation', ','],
      ['quotedIdentifier', '"B"'],
      ['keyword', 'FROM'],
      ['identifier', 't'],
      ['keyword', 'WHERE'],
      ['identifier', 'c'],
      ['operator', '='],
      ['parameter', '$1'],
      ['keyword', 'AND'],
      ['identifier', 'd'],
      ['operator', '='],
      ['string', "'x'"],
      ['comment', '-- note'],
    ]);
  });

  it('reads double quotes as strings in MySQL', () => {
    expect(typed('SELECT "x"', 'mysql')).toEqual([
      ['keyword', 'SELECT'],
      ['string', '"x"'],
    ]);
  });

  it('reads numbers and casts', () => {
    expect(typed('SELECT 1.5e-3::numeric, .5')).toEqual([
      ['keyword', 'SELECT'],
      ['number', '1.5e-3'],
      ['operator', '::'],
      ['identifier', 'numeric'],
      ['punctuation', ','],
      ['number', '.5'],
    ]);
  });
});
