import { describe, expect, it } from 'vitest';

import { clauseAt, completionTarget, resolveSources } from '../cm/completion/aliases';

describe('resolveSources', () => {
  it('resolves FROM and JOIN sources with their aliases (acceptance criterion 2)', () => {
    expect(
      resolveSources('SELECT o. FROM orders o JOIN customers c ON c.id = o.customer_id', 'postgres'),
    ).toEqual([
      { schema: null, table: 'orders', alias: 'o' },
      { schema: null, table: 'customers', alias: 'c' },
    ]);
  });

  it('handles AS, schema-qualified and quoted names', () => {
    expect(
      resolveSources(
        'SELECT * FROM public.orders AS o LEFT OUTER JOIN "Order Items" "oi" USING (id)',
        'postgres',
      ),
    ).toEqual([
      { schema: 'public', table: 'orders', alias: 'o' },
      { schema: null, table: 'Order Items', alias: 'oi' },
    ]);
    expect(resolveSources('SELECT * FROM `shop`.`Orders` o', 'mysql')).toEqual([
      { schema: 'shop', table: 'Orders', alias: 'o' },
    ]);
  });

  it('reads comma-separated FROM lists and sources without aliases', () => {
    expect(resolveSources('SELECT * FROM orders, customers c WHERE', 'postgres')).toEqual([
      { schema: null, table: 'orders', alias: null },
      { schema: null, table: 'customers', alias: 'c' },
    ]);
  });

  it('does not take a following keyword for an alias', () => {
    expect(resolveSources('SELECT * FROM orders NATURAL JOIN customers WHERE x', 'postgres')).toEqual([
      { schema: null, table: 'orders', alias: null },
      { schema: null, table: 'customers', alias: null },
    ]);
    expect(resolveSources('SELECT * FROM orders o LIMIT 5', 'mysql')).toEqual([
      { schema: null, table: 'orders', alias: 'o' },
    ]);
  });

  it('skips derived tables but keeps reading after them', () => {
    expect(resolveSources('SELECT * FROM (SELECT * FROM x) s JOIN orders o ON true', 'postgres')).toEqual([
      { schema: null, table: 'x', alias: null },
      { schema: null, table: 'orders', alias: 'o' },
    ]);
  });

  it('reads UPDATE, INSERT INTO and DELETE FROM targets', () => {
    expect(resolveSources('UPDATE orders o SET total = 1', 'postgres')).toEqual([
      { schema: null, table: 'orders', alias: 'o' },
    ]);
    expect(resolveSources('INSERT INTO orders (id) VALUES (1)', 'postgres')).toEqual([
      { schema: null, table: 'orders', alias: null },
    ]);
    expect(resolveSources('DELETE FROM orders WHERE id = 1', 'postgres')).toEqual([
      { schema: null, table: 'orders', alias: null },
    ]);
  });
});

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
