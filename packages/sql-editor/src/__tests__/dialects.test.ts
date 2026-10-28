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
});
