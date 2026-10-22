import { describe, expect, it } from 'vitest';

import { dialectOf } from '../dialect';

describe('dialectOf', () => {
  it('is the engine id for engines with a dialect of their own, generic otherwise', () => {
    expect(['postgres', 'mysql', 'mariadb', 'sqlite'].map(dialectOf)).toEqual([
      'postgres',
      'mysql',
      'mariadb',
      'sqlite',
    ]);
    expect(dialectOf('cockroachdb')).toBe('generic');
    expect(dialectOf(null)).toBe('generic');
  });

  it('is duckdb for DuckDB (WP 5.4)', () => {
    expect(dialectOf('duckdb')).toBe('duckdb');
  });
});
