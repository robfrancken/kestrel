import { describe, expect, it } from 'vitest';

import { RULES } from '../src/dialects';
import { findParameters, tokenize } from '../src';
import { loadCorpus } from './corpus';

// WP 5.5 PR 2 (plan §2.10): ClickHouse's lexer, as src/Parsers/Lexer.cpp reads SQL. Each rule here decides where a
// string, name or comment ends, so a reading that differs could hide an outside call from the classifier (Review
// Focus 2); test/corpus/clickhouse classifies the traps.

const types = (sql: string) =>
  tokenize(sql, 'clickhouse')
    .filter((token) => token.type !== 'whitespace')
    .map(({ type, text }) => [type, text]);

describe('the clickhouse lexer', () => {
  describe('comments', () => {
    it('nests block comments', () => {
      expect(types('/* a /* b */ c */ SELECT 1')).toEqual([
        ['comment', '/* a /* b */ c */'],
        ['keyword', 'SELECT'],
        ['number', '1'],
      ]);
    });

    it('reads // and -- with no space after them as line comments', () => {
      expect(types('SELECT 1 // x')).toEqual([
        ['keyword', 'SELECT'],
        ['number', '1'],
        ['comment', '// x'],
      ]);
      expect(types('SELECT 1 --x')).toEqual([
        ['keyword', 'SELECT'],
        ['number', '1'],
        ['comment', '--x'],
      ]);
    });

    it('ends a line comment only at a newline', () => {
      expect(types("SELECT 1 -- a\r, url('x')\nSELECT 2").slice(2)).toEqual([
        ['comment', "-- a\r, url('x')"],
        ['keyword', 'SELECT'],
        ['number', '2'],
      ]);
    });

    it('reads # as a comment only before a space or !, and #x as an error token', () => {
      expect(types('# x')).toEqual([['comment', '# x']]);
      expect(types('#!x')).toEqual([['comment', '#!x']]);
      expect(types('#x')).toEqual([
        ['other', '#'],
        ['identifier', 'x'],
      ]);
      expect(types('#\tx')[0]).toEqual(['other', '#']);
    });
  });

  describe('whitespace', () => {
    const cases = loadCorpus().filter(
      (item) => item.dialect === 'clickhouse' && item.id.endsWith('between url and ('),
    );

    it("has one corpus case for each of ClickHouse's Unicode spaces", () => {
      expect(cases.map((item) => item.sql.charAt('SELECT * FROM url'.length))).toEqual([
        ...RULES.clickhouse.extraSpaces,
      ]);
      expect(RULES.clickhouse.extraSpaces).toBe('\u0085 ᠎           ​‌‍' + '    ⁠　﻿');
    });

    it.each(cases.map((item) => [item.id, item.sql]))('%s lexes the space as whitespace', (_, sql) => {
      const tokens = tokenize(sql, 'clickhouse');
      const url = tokens.findIndex((token) => token.text === 'url');
      expect(tokens.slice(url, url + 3).map(({ type, text }) => [type, text])).toEqual([
        ['identifier', 'url'],
        ['whitespace', sql.charAt('SELECT * FROM url'.length)],
        ['punctuation', '('],
      ]);
    });

    it('reads every other non-ASCII character outside quotes as an other token', () => {
      expect(types('SELECT é, 2 − 1, a b, 😀')).toEqual([
        ['keyword', 'SELECT'],
        ['other', 'é'],
        ['punctuation', ','],
        ['number', '2'],
        ['other', '−'],
        ['number', '1'],
        ['punctuation', ','],
        ['identifier', 'a'],
        ['other', ' '],
        ['identifier', 'b'],
        ['punctuation', ','],
        ['other', '😀'],
      ]);
      expect(types('abcé')).toEqual([
        ['identifier', 'abc'],
        ['other', 'é'],
      ]);
    });
  });

  describe('strings and names', () => {
    it.each(["'it\\'s'", "'it''s'", "‘it's’", "'a\\\\'", "‘a''’"])('reads %s as one string', (sql) => {
      expect(types(sql)).toEqual([['string', sql]]);
    });

    it('ends a Unicode-quoted string at its first right quote', () => {
      expect(types('‘a’’b’')).toEqual([
        ['string', '‘a’'],
        ['other', '’'],
        ['identifier', 'b'],
        ['other', '’'],
      ]);
    });

    it.each(['`a\\`b`', '"a\\"b"', '`a``b`', '"a""b"', '“a b”', '“a"b”'])(
      'reads %s as one quoted name',
      (sql) => {
        expect(types(sql)).toEqual([['quotedIdentifier', sql]]);
      },
    );

    it.each(["$$a'b$$", '$t1$x$t1$', '$1$x$1$', '$_$;$_$'])('reads %s as one heredoc string', (sql) => {
      expect(types(sql)).toEqual([['string', sql]]);
    });

    it('reads an unclosed $$ as a $ token, and an unclosed $tag$ as a name', () => {
      expect(types('$$ 1')).toEqual([
        ['other', '$'],
        ['other', '$'],
        ['number', '1'],
      ]);
      expect(types('$$')).toEqual([
        ['other', '$'],
        ['other', '$'],
      ]);
      expect(types('$t$x')).toEqual([['identifier', '$t$x']]);
    });

    it('reads a $…$ that servers before 25.8 take as a heredoc as one other token, when it comes again', () => {
      expect(types('$-$ -- $-$')[0]).toEqual(['other', '$-$']);
      expect(types("$a'$ ' $a'$")[0]).toEqual(['other', "$a'$"]);
      expect(types('$x, $y')[0]).toEqual(['identifier', '$x']);
      expect(types('$ - $ 1')[0]).toEqual(['other', '$']);
    });

    it('reads $x and a$b as names, never parameters', () => {
      expect(types('$x, a$b, $1')).toEqual([
        ['identifier', '$x'],
        ['punctuation', ','],
        ['identifier', 'a$b'],
        ['punctuation', ','],
        ['identifier', '$1'],
      ]);
    });

    it('ends a word that starts with digits before a $', () => {
      expect(types("1a$$'$$")).toEqual([
        ['identifier', '1a'],
        ['string', "$$'$$"],
      ]);
      expect(types('1e5x .5a')).toEqual([
        ['identifier', '1e5x'],
        ['number', '.5'],
        ['identifier', 'a'],
      ]);
    });
  });

  describe('parameters and operators', () => {
    it('lexes a substitution token by token, and finds no parameter in it', () => {
      expect(types('{id:UInt32}')).toEqual([
        ['punctuation', '{'],
        ['identifier', 'id'],
        ['other', ':'],
        ['identifier', 'UInt32'],
        ['punctuation', '}'],
      ]);
      expect(findParameters('SELECT {id:UInt32}', 'clickhouse')).toEqual([]);
    });

    it("lexes a '}' inside a substitution's type as a string", () => {
      expect(types("{x:Enum8('}' = 1)}")).toContainEqual(['string', "'}'"]);
      expect(findParameters("SELECT {x:Enum8('}' = 1)}", 'clickhouse')).toEqual([]);
    });

    it('reads ? and : of the ternary operator as no parameter', () => {
      expect(findParameters('SELECT a ? 1 : 2, ?', 'clickhouse').map((p) => p.text)).toEqual(['?']);
      expect(findParameters('SELECT a ? b :c', 'clickhouse')).toEqual([]);
    });

    it('finds :name, but not in a cast', () => {
      expect(findParameters('SELECT x::UInt8', 'clickhouse')).toEqual([]);
      expect(findParameters('SELECT * FROM t WHERE a = :name', 'clickhouse').map((p) => p.text)).toEqual([
        ':name',
      ]);
    });

    it('reads \\G as a delimiter and a lone backslash as an error token', () => {
      expect(types('SELECT 1\\G')).toEqual([
        ['keyword', 'SELECT'],
        ['number', '1'],
        ['punctuation', '\\G'],
      ]);
      expect(types('\\ x')[0]).toEqual(['other', '\\']);
    });
  });
});
