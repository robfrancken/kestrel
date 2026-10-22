import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { RULES, rulesFor } from '../src/dialects';
import { classify, formatSql, quoteIdentifier, splitStatements } from '../src';
import type { SqlDialect } from '../src/types';
import { loadCorpus } from './corpus';

const SRC = join(import.meta.dirname, '../src');
const DIALECTS: SqlDialect[] = ['duckdb', 'generic', 'mariadb', 'mysql', 'postgres', 'sqlite'];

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
      expect(text, name).not.toMatch(/'(postgres|mysql|mariadb|sqlite|generic|duckdb)'/);
    }
  });

  // WP 5.4: DuckDB starts from the Postgres rules; WP 5.4 PR 2 adds what DuckDB does differently.
  it('splits and classifies duckdb like postgres', () => {
    const cases = loadCorpus().filter((c) => c.dialect === 'postgres');
    expect(cases.length).toBeGreaterThan(20);
    for (const { id, sql } of cases) {
      const postgres = splitStatements(sql, 'postgres');
      expect(splitStatements(sql, 'duckdb'), id).toEqual(postgres);
      for (const { text } of postgres)
        expect(classify(text, 'duckdb'), id).toEqual(classify(text, 'postgres'));
    }
    for (const name of ['plain', 'Mixed', 'with space', 'a"b', 'select'])
      expect(quoteIdentifier(name, 'duckdb'), name).toBe(quoteIdentifier(name, 'postgres'));
  });

  it("formats duckdb with sql-formatter's duckdb language", () => {
    // A struct literal: the postgresql language can't parse it.
    const options = { keywordCase: 'upper', indent: '  ' } as const;
    expect(formatSql("SELECT {'a': 1} AS s", 'duckdb', options)).toBe("SELECT\n  {'a': 1} AS s");
  });
});
