import { MariaSQL, MSSQL, MySQL, PostgreSQL, SQLite, StandardSQL } from '@codemirror/lang-sql';
import { describe, expect, it } from 'vitest';

import { dialectFor } from '../cm/dialects';

describe('dialectFor', () => {
  it("maps each dialect id to CodeMirror's dialect", () => {
    expect(dialectFor('postgres')).toBe(PostgreSQL);
    expect(dialectFor('mysql')).toBe(MySQL);
    expect(dialectFor('mariadb')).toBe(MariaSQL);
    expect(dialectFor('sqlite')).toBe(SQLite);
    expect(dialectFor('generic')).toBe(StandardSQL);
  });

  it('highlights DuckDB as PostgreSQL, which it is closest to (WP 5.4)', () => {
    expect(dialectFor('duckdb')).toBe(PostgreSQL);
  });

  it("highlights SQL Server as CodeMirror's MSSQL (WP 5.3)", () => {
    expect(dialectFor('sqlserver')).toBe(MSSQL);
  });

  it('highlights CockroachDB and Amazon Redshift as PostgreSQL (WP 5.6)', () => {
    expect(dialectFor('cockroachdb')).toBe(PostgreSQL);
    expect(dialectFor('redshift')).toBe(PostgreSQL);
  });

  it('reads # and // as comments in ClickHouse, and backticks as names (WP 5.5)', () => {
    const nodes = (sql: string, dialect = dialectFor('clickhouse')) => {
      const names: string[] = [];
      dialect.language.parser.parse(sql).iterate({ enter: (node) => void names.push(node.name) });
      return names;
    };
    expect(nodes('SELECT 1 # note')).toContain('LineComment');
    expect(nodes('SELECT 1 // note')).toContain('LineComment');
    expect(nodes('SELECT `a b`')).toContain('QuotedIdentifier');
    // Standard SQL has neither comment.
    expect(nodes('SELECT 1 # note', StandardSQL)).not.toContain('LineComment');
  });

  it('reads ClickHouse heredocs, tagged or not, as one string, as sql-tools does (WP 5.5 PR 2)', () => {
    const strings = (sql: string) => {
      const found: string[] = [];
      dialectFor('clickhouse')
        .language.parser.parse(sql)
        .iterate({
          enter: (node) => void (node.name === 'String' && found.push(sql.slice(node.from, node.to))),
        });
      return found;
    };
    expect(strings("SELECT $$a'b -- c$$, $t1$x;y$t1$")).toEqual(["$$a'b -- c$$", '$t1$x;y$t1$']);
    expect(strings("SELECT 'it\\'s'")).toEqual(["'it\\'s'"]);
  });
});
