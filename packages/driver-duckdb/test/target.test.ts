import type { ConnectParams } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { targetOf } from '../src/target';
import { params } from './support';

const of = (file: string, options: ConnectParams['options'] = {}) => targetOf(params({ file, options }));

describe('targetOf', () => {
  it('opens :memory: as a private in-memory database', () => {
    expect(of(':memory:')).toEqual({ kind: 'memory' });
  });

  it.each([
    ['/d/orders.parquet', 'read_parquet'],
    ['/d/People.CSV', 'read_csv'],
    ['/d/people.tsv', 'read_csv'],
    ['/d/people.json', 'read_json'],
    ['/d/people.JSONL', 'read_json'],
    ['/d/people.ndjson', 'read_json'],
  ])('opens %s as a view through %s', (path, reader) => {
    expect(of(path)).toEqual({ kind: 'data', path, reader });
  });

  it('opens anything else as a database file, created only when asked', () => {
    expect(of('/d/shop.duckdb')).toEqual({ kind: 'database', path: '/d/shop.duckdb', create: false });
    expect(of('/d/shop.db', { create: 'true' })).toEqual({
      kind: 'database',
      path: '/d/shop.db',
      create: true,
    });
    expect(of('/d/archive', { create: 'off' })).toEqual({
      kind: 'database',
      path: '/d/archive',
      create: false,
    });
  });

  it('refuses an empty file and a bad create option', () => {
    expect(() => of('')).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    expect(() => of('  ')).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    expect(() => of('/d/x.duckdb', { create: 'maybe' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });
});
