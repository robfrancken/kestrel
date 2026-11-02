import { describe, expect, it } from 'vitest';

import { dialectOf } from '../dialect';

// The one engine-to-dialect map of the app (WP 5.7): every feature takes an engine's dialect from here.
describe('dialectOf', () => {
  it('is the engine id for engines with a dialect of their own, generic otherwise', () => {
    expect(['postgres', 'mysql', 'mariadb', 'sqlite'].map(dialectOf)).toEqual([
      'postgres',
      'mysql',
      'mariadb',
      'sqlite',
    ]);
    expect(dialectOf('oracle')).toBe('generic');
    expect(dialectOf(null)).toBe('generic');
    expect(dialectOf(undefined)).toBe('generic');
  });

  it('is duckdb for DuckDB (WP 5.4)', () => {
    expect(dialectOf('duckdb')).toBe('duckdb');
  });

  it('is sqlserver for SQL Server (WP 5.3)', () => {
    expect(dialectOf('sqlserver')).toBe('sqlserver');
  });

  it('is clickhouse for ClickHouse (WP 5.5)', () => {
    expect(dialectOf('clickhouse')).toBe('clickhouse');
  });

  it('is cockroachdb and redshift for CockroachDB and Amazon Redshift (WP 5.6)', () => {
    expect(dialectOf('cockroachdb')).toBe('cockroachdb');
    expect(dialectOf('redshift')).toBe('redshift');
  });

  it('is sqlite for libSQL (WP 5.7)', () => {
    expect(dialectOf('libsql')).toBe('sqlite');
  });

  it('is the only one: no database feature keeps a copy of its own', () => {
    const sources = import.meta.glob<string>('../../applets/database/**/*.{ts,vue}', {
      query: '?raw',
      import: 'default',
      eager: true,
    });
    const copies = Object.entries(sources)
      .filter(([, text]) => /\b(?:function\s+dialectOf\b|const\s+dialectOf\s*=)/.test(text))
      .map(([file]) => file);
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    expect(copies).toEqual([]);
  });
});
