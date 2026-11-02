import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { RULES, rulesFor } from '../src/dialects';
import { classify, findParameters, formatSql, quoteIdentifier, splitStatements, tokenize } from '../src';
import type { SqlDialect } from '../src/types';
import { loadCorpus } from './corpus';

const SRC = join(import.meta.dirname, '../src');
const DIALECTS: SqlDialect[] = [
  'clickhouse',
  'cockroachdb',
  'duckdb',
  'generic',
  'mariadb',
  'mysql',
  'postgres',
  'redshift',
  'sqlite',
  'sqlserver',
];

/** The package's own source files outside `src/dialects/` and the tests; `types.ts` declares the dialect union. */
const sources = readdirSync(SRC)
  .filter((name) => name.endsWith('.ts') && name !== 'types.ts')
  .map((name) => ({ name, text: readFileSync(join(SRC, name), 'utf8') }));

describe('dialect rules (WP 4.1)', () => {
  it('has one rules file per SqlDialect value', () => {
    expect(Object.keys(RULES).sort()).toEqual(DIALECTS);
    expect(readdirSync(join(SRC, 'dialects')).sort()).toEqual(
      [...DIALECTS.map((dialect) => `${dialect}.ts`), 'index.ts'].sort(),
    );
    for (const dialect of DIALECTS) expect(rulesFor(dialect).dialect).toBe(dialect);
  });

  it('keeps dialect checks inside src/dialects', () => {
    expect(sources.length).toBeGreaterThan(5);
    for (const { name, text } of sources) {
      expect(text, name).not.toMatch(/dialect\s*[!=]==/);
      expect(text, name).not.toMatch(/Record<SqlDialect/);
      // Naming a dialect is a branch on it: `isMySql(dialect)`, `new Set(['mysql', …]).has(dialect)`.
      expect(text, name).not.toMatch(
        /'(postgres|mysql|mariadb|sqlite|generic|duckdb|sqlserver|cockroachdb|redshift|clickhouse)'/,
      );
    }
  });

  // WP 5.4: DuckDB quotes as Postgres does; where its splitting and classification differ, test/corpus/duckdb pins it.
  it('quotes duckdb identifiers as postgres does', () => {
    for (const name of ['plain', 'Mixed', 'with space', 'a"b', 'select'])
      expect(quoteIdentifier(name, 'duckdb'), name).toBe(quoteIdentifier(name, 'postgres'));
  });

  it("formats duckdb with sql-formatter's duckdb language", () => {
    // A struct literal: the postgresql language can't parse it.
    const options = { keywordCase: 'upper', indent: '  ' } as const;
    expect(formatSql("SELECT {'a': 1} AS s", 'duckdb', options)).toBe("SELECT\n  {'a': 1} AS s");
  });

  // WP 5.3: SQL Server starts as generic with [bracket] quoting; WP 5.3 PR 2 adds GO batches and T-SQL classification.
  it('quotes sqlserver identifiers in brackets, doubling a closing bracket', () => {
    expect(quoteIdentifier('a]b', 'sqlserver')).toBe('[a]]b]');
    expect(quoteIdentifier('with space', 'sqlserver')).toBe('[with space]');
    expect(quoteIdentifier('a"b[c', 'sqlserver')).toBe('[a"b[c]');
  });

  it('reads [x y] and "x" as quoted identifiers on sqlserver', () => {
    const types = (sql: string) => tokenize(sql, 'sqlserver').map(({ type, text }) => ({ type, text }));
    expect(types('[x y]')).toEqual([{ type: 'quotedIdentifier', text: '[x y]' }]);
    expect(types('"x"')).toEqual([{ type: 'quotedIdentifier', text: '"x"' }]);
  });

  it('reads @x as a variable, never a parameter, on sqlserver', () => {
    const found = findParameters('SELECT @x, @@ROWCOUNT, :y, ?', 'sqlserver').map((p) => p.text);
    expect(found).toEqual([':y', '?']);
  });

  it("formats sqlserver with sql-formatter's transactsql language", () => {
    // Bracket quotes: the generic sql language can't parse them.
    const options = { keywordCase: 'upper', indent: '  ' } as const;
    expect(formatSql('select [a] from [t]', 'sqlserver', options)).toBe('SELECT\n  [a]\nFROM\n  [t]');
    expect(formatSql('select @x, :y, ?', 'sqlserver', options)).toBe('SELECT\n  @x,\n  :y,\n  ?');
  });

  // WP 5.6: CockroachDB and Amazon Redshift start from the Postgres rules, and CockroachDB's SQL is in them (PR 2).
  // Redshift reads a backslash in a string as an escape, and every COPY is unknown there (it has no FROM STDIN), so
  // only Postgres SQL with neither reads alike there.
  it('splits, classifies and quotes cockroachdb, and redshift without backslashes or COPY, like postgres', () => {
    const cases = loadCorpus().filter((c) => c.dialect === 'postgres');
    expect(cases.length).toBeGreaterThan(20);
    for (const dialect of ['cockroachdb', 'redshift'] as const) {
      for (const { id, sql } of cases) {
        if (dialect === 'redshift' && /\\|\bcopy\b/i.test(sql)) continue;
        const postgres = splitStatements(sql, 'postgres');
        expect(splitStatements(sql, dialect), `${dialect} ${id}`).toEqual(postgres);
        for (const { text } of postgres)
          expect(classify(text, dialect), `${dialect} ${id}`).toEqual(classify(text, 'postgres'));
      }
      for (const name of ['plain', 'Mixed', 'with space', 'a"b', 'select'])
        expect(quoteIdentifier(name, dialect), `${dialect} ${name}`).toBe(quoteIdentifier(name, 'postgres'));
    }
  });

  it("formats cockroachdb with sql-formatter's postgresql language and redshift with its redshift one", () => {
    // QUALIFY is a clause in Redshift; the postgresql language reads it as an alias.
    const options = { keywordCase: 'upper', indent: '  ' } as const;
    const sql = 'select a from t qualify row_number() over () = 1';
    expect(formatSql(sql, 'cockroachdb', options)).toBe(formatSql(sql, 'postgres', options));
    expect(formatSql(sql, 'redshift', options)).toBe(
      'SELECT\n  a\nFROM\n  t\nQUALIFY\n  row_number() over () = 1',
    );
  });

  // WP 5.5 PR 1: ClickHouse starts as generic with backtick quoting and sql-formatter's clickhouse language; PR 2 adds
  // the lexer and the classification it needs.
  it("quotes clickhouse identifiers with backticks, and formats with sql-formatter's clickhouse language", () => {
    expect(quoteIdentifier('a', 'clickhouse')).toBe('`a`');
    expect(quoteIdentifier('a`b', 'clickhouse')).toBe('`a``b`');
    // A backslash escapes the next character in a quoted name too (PR 2), so it is doubled.
    expect(quoteIdentifier('a`\\b', 'clickhouse')).toBe('`a``\\\\b`');
    expect(tokenize(quoteIdentifier('a`\\b', 'clickhouse'), 'clickhouse').map((t) => t.type)).toEqual([
      'quotedIdentifier',
    ]);
    expect(splitStatements('SELECT `a;b` FROM t; SELECT 2', 'clickhouse').map((s) => s.text)).toEqual([
      'SELECT `a;b` FROM t',
      'SELECT 2',
    ]);
    // A backslash escapes the next character in a string, as the server reads it.
    expect(splitStatements("SELECT 'a\\';b'; SELECT 2", 'clickhouse').map((s) => s.text)).toEqual([
      "SELECT 'a\\';b'",
      'SELECT 2',
    ]);
    // ARRAY JOIN is a clause in ClickHouse; the sql language reads ARRAY as a name.
    const options = { keywordCase: 'upper', indent: '  ' } as const;
    expect(formatSql('select a from t array join b', 'clickhouse', options)).toBe(
      'SELECT\n  a\nFROM\n  t\n  ARRAY JOIN b',
    );
  });

  // WP 5.5 PR 2: ClickHouse's own lexing and classification rules are off everywhere else, so no other dialect's
  // results change.
  it('turns the clickhouse-only rules off in every other dialect', () => {
    const off = {
      slashComments: false,
      hashCommentNeedsSpace: false,
      identifierEscapes: false,
      heredocs: false,
      dollarNames: false,
      unicodeQuotes: false,
      substitutions: false,
      ternaryColon: false,
      splitOnVerticalDelimiter: false,
      parallelWith: false,
      asciiWords: false,
      alterMutations: false,
      withIsQuery: false,
      setDefaultRole: false,
    };
    const empty = [
      'readOnlySettings',
      'unknownStarts',
      'extraDdl',
      'outsideWords',
      'outsidePhrases',
      'alterDrops',
      'whereEnds',
      'sideEffectPrefixes',
    ] as const;
    for (const dialect of DIALECTS.filter((one) => one !== 'clickhouse')) {
      const rules = rulesFor(dialect);
      expect(rules, dialect).toMatchObject(off);
      for (const name of empty) expect([...rules[name]], `${dialect} ${name}`).toEqual([]);
    }
    const clickhouse = rulesFor('clickhouse');
    for (const name of Object.keys(off)) expect(clickhouse[name as keyof typeof off], name).toBe(true);
    for (const name of empty) expect([...clickhouse[name]].length, name).toBeGreaterThan(0);
  });
});
