import { describe, expect, it } from 'vitest';

import { parseDuckdbUrl } from '../src/url';

describe('parseDuckdbUrl', () => {
  it.each([
    ['duckdb:///data/shop.duckdb', '/data/shop.duckdb'],
    ['duckdb://:memory:', ':memory:'],
    ['duckdb:///C:/data/shop.duckdb', 'C:/data/shop.duckdb'],
    ['/data/orders 2026.parquet', '/data/orders 2026.parquet'],
    ['C:\\data\\shop.ddb', 'C:\\data\\shop.ddb'],
    ['  /data/people.CSV  ', '/data/people.CSV'],
    ['duckdb:///data/caf%C3%A9.duckdb', '/data/café.duckdb'],
  ])('reads %j as file %j, always as engine duckdb', (input, file) => {
    expect(parseDuckdbUrl(input)).toEqual({ draft: { engine: 'duckdb', file }, warnings: [] });
  });

  it('reads create, and warns about other parameters', () => {
    expect(parseDuckdbUrl('duckdb:///x.duckdb?create=true&threads=2')).toEqual({
      draft: { engine: 'duckdb', file: '/x.duckdb', options: { create: 'true' } },
      warnings: ['The URL parameter threads is not supported and is ignored.'],
    });
  });

  it('warns about a relative path', () => {
    expect(parseDuckdbUrl('shop.duckdb').warnings).toHaveLength(1);
  });

  it.each(['', 'duckdb://', 'postgres://h/db', 'duckdb:///x.duckdb?create=maybe', 'duckdb:///%E0%A4%A'])(
    'refuses %j',
    (input) => {
      expect(() => parseDuckdbUrl(input)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    },
  );
});
