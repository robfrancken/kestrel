import { describe, expect, it } from 'vitest';

import { tokenize, type SqlDialect, type Token } from '../index';

// The API pins live in api.test.ts.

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

  it.each<[SqlDialect, string, [Token['type'], string][]]>([
    [
      'postgres',
      'SELECT 0x1F, 0b101, 0o17',
      [
        ['keyword', 'SELECT'],
        ['number', '0x1F'],
        ['punctuation', ','],
        ['number', '0b101'],
        ['punctuation', ','],
        ['number', '0o17'],
      ],
    ],
    [
      'mysql',
      'SELECT 0xFF',
      [
        ['keyword', 'SELECT'],
        ['number', '0xFF'],
      ],
    ],
    [
      'postgres',
      'a /* x /* y */ z */ b',
      [
        ['identifier', 'a'],
        ['comment', '/* x /* y */ z */'],
        ['identifier', 'b'],
      ],
    ],
    [
      'mysql',
      'a /* x /* y */ b',
      [
        ['identifier', 'a'],
        ['comment', '/* x /* y */'],
        ['identifier', 'b'],
      ],
    ],
    [
      'mysql',
      'a--b -- c',
      [
        ['identifier', 'a'],
        ['operator', '-'],
        ['operator', '-'],
        ['identifier', 'b'],
        ['comment', '-- c'],
      ],
    ],
    [
      'postgres',
      'a--b',
      [
        ['identifier', 'a'],
        ['comment', '--b'],
      ],
    ],
    [
      'postgres',
      'a # b',
      [
        ['identifier', 'a'],
        ['other', '#'],
        ['identifier', 'b'],
      ],
    ],
    [
      'mysql',
      '/*!40101 SET x */',
      [
        ['other', '/*!40101'],
        ['keyword', 'SET'],
        ['identifier', 'x'],
        ['other', '*/'],
      ],
    ],
    [
      'mariadb',
      '/*M!100100 SET x */',
      [
        ['other', '/*M!100100'],
        ['keyword', 'SET'],
        ['identifier', 'x'],
        ['other', '*/'],
      ],
    ],
    ['mysql', '/*M!100100 SET x */', [['comment', '/*M!100100 SET x */']]],
    [
      'postgres',
      '$1, $$a$$, $q$b$q$, a$$b',
      [
        ['parameter', '$1'],
        ['punctuation', ','],
        ['string', '$$a$$'],
        ['punctuation', ','],
        ['string', '$q$b$q$'],
        ['punctuation', ','],
        ['identifier', 'a$$b'],
      ],
    ],
    [
      'sqlite',
      '?, ?2, :a, @b, $c',
      [
        ['parameter', '?'],
        ['punctuation', ','],
        ['parameter', '?2'],
        ['punctuation', ','],
        ['parameter', ':a'],
        ['punctuation', ','],
        ['parameter', '@b'],
        ['punctuation', ','],
        ['parameter', '$c'],
      ],
    ],
    [
      'mysql',
      '@a, @@global.x, ?',
      [
        ['identifier', '@a'],
        ['punctuation', ','],
        ['identifier', '@@global.x'],
        ['punctuation', ','],
        ['parameter', '?'],
      ],
    ],
    [
      'sqlite',
      '[a b], `c`, "d"',
      [
        ['quotedIdentifier', '[a b]'],
        ['punctuation', ','],
        ['quotedIdentifier', '`c`'],
        ['punctuation', ','],
        ['quotedIdentifier', '"d"'],
      ],
    ],
    [
      'postgres',
      "'it''s', E'\\n', e'x'",
      [
        ['string', "'it''s'"],
        ['punctuation', ','],
        ['string', "E'\\n'"],
        ['punctuation', ','],
        ['string', "e'x'"],
      ],
    ],
  ])('reads %s tokens: %s', (dialect, sql, expected) => {
    expect(typed(sql, dialect)).toEqual(expected);
  });
});
