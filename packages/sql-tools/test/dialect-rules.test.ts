import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { RULES, rulesFor } from '../src/dialects';
import { findParameters, formatSql, quoteIdentifier, tokenize } from '../src';
import type { SqlDialect } from '../src/types';

const SRC = join(import.meta.dirname, '../src');
const DIALECTS: SqlDialect[] = ['duckdb', 'generic', 'mariadb', 'mysql', 'postgres', 'sqlite', 'sqlserver'];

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
      expect(text, name).not.toMatch(/'(postgres|mysql|mariadb|sqlite|generic|duckdb|sqlserver)'/);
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
});
