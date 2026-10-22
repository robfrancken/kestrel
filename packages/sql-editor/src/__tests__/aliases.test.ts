import { describe, expect, it } from 'vitest';

import { clauseAt, completionTarget } from '../cm/completion/aliases';

describe('clauseAt', () => {
  const at = (sql: string): string | null => clauseAt(sql, sql.indexOf('|'), 'postgres');
  it('finds the clause the cursor is in', () => {
    expect(at('SELECT | FROM t')).toBe('select');
    expect(at('SELECT a FROM |')).toBe('from');
    expect(at('SELECT a FROM t JOIN |')).toBe('from');
    expect(at('SELECT a FROM t JOIN u ON |')).toBe('on');
    expect(at('SELECT a FROM t WHERE a = 1 AND |')).toBe('where');
    expect(at('SELECT a FROM t GROUP BY |')).toBe('group by');
    expect(at('SELECT a FROM t ORDER BY a, |')).toBe('order by');
    expect(at('UPDATE |')).toBe('from');
    expect(at('|')).toBeNull();
  });
});

describe('completionTarget', () => {
  const target = (sql: string, dialect: 'postgres' | 'mysql' = 'postgres') =>
    completionTarget(sql.replace('|', ''), sql.indexOf('|'), dialect);

  it('finds the word being typed and its qualifier', () => {
    expect(target('SELECT o.| FROM orders o')).toEqual({ from: 9, typed: '', qualifier: ['o'], quote: null });
    expect(target('SELECT o.na| FROM orders o')).toEqual({
      from: 9,
      typed: 'na',
      qualifier: ['o'],
      quote: null,
    });
    expect(target('SELECT * FROM public.or|')).toEqual({
      from: 21,
      typed: 'or',
      qualifier: ['public'],
      quote: null,
    });
    expect(target('SELECT na|')).toEqual({ from: 7, typed: 'na', qualifier: [], quote: null });
  });

  it('understands quoted qualifiers and an opened quote', () => {
    expect(target('SELECT "Order Items".| FROM "Order Items"')).toEqual({
      from: 21,
      typed: '',
      qualifier: ['Order Items'],
      quote: null,
    });
    expect(target('SELECT "Ord|')).toEqual({ from: 7, typed: 'Ord', qualifier: [], quote: '"' });
    expect(target('SELECT `Ord|', 'mysql')).toEqual({ from: 7, typed: 'Ord', qualifier: [], quote: '`' });
  });

  it('returns null inside strings and comments', () => {
    expect(target("SELECT 'na|")).toBeNull();
    expect(target('SELECT 1 -- na|')).toBeNull();
  });
});
