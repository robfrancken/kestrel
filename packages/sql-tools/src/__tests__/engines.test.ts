import { describe, expect, it } from 'vitest';

import { dialectOfEngine, splitStatements } from '../index';

// The SQL dialect an engine writes (WP 5.7): one map for the app, the core's fallback and the mock.
describe('dialectOfEngine', () => {
  it('names each dialect’s own engine', () => {
    expect(['postgres', 'mysql', 'mariadb', 'sqlite', 'duckdb', 'sqlserver'].map(dialectOfEngine)).toEqual([
      'postgres',
      'mysql',
      'mariadb',
      'sqlite',
      'duckdb',
      'sqlserver',
    ]);
  });

  // WP 5.6: CockroachDB and Amazon Redshift write their own dialects, which start from Postgres's rules.
  it('names CockroachDB and Amazon Redshift as their own dialects', () => {
    expect(dialectOfEngine('cockroachdb')).toBe('cockroachdb');
    expect(dialectOfEngine('redshift')).toBe('redshift');
  });

  // WP 5.5: ClickHouse writes its own dialect.
  it('names ClickHouse as its own dialect', () => {
    expect(dialectOfEngine('clickhouse')).toBe('clickhouse');
  });

  it('gives libSQL the SQLite dialect', () => {
    expect(dialectOfEngine('libsql')).toBe('sqlite');
  });

  it('is generic for any other engine, and for none', () => {
    for (const engine of ['oracle', 'generic', '', 'toString', '__proto__', null, undefined])
      expect(dialectOfEngine(engine)).toBe('generic');
  });

  it('splits a libSQL trigger as SQLite does: one statement', () => {
    const trigger =
      'CREATE TRIGGER t AFTER INSERT ON a BEGIN INSERT INTO b VALUES (1); UPDATE c SET x = 1; END;';
    expect(splitStatements(trigger, dialectOfEngine('libsql'))).toHaveLength(1);
    expect(splitStatements(trigger, 'generic').length).toBeGreaterThan(1);
  });
});
