import { describe, expect, it } from 'vitest';

import { resolveSources } from '../index';

// The FROM, JOIN, UPDATE and INTO sources of a statement with their aliases: the editor's completion (WP 1.10 item 5)
// and the drivers' plans (WP 5.9), which show an alias where the statement gave one.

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

  it('reads SQLite’s main. prefix and aliases in subqueries, so a plan’s alias finds its table', () => {
    expect(
      resolveSources(
        'SELECT (SELECT max(total) FROM suite_orders o WHERE o.customer_id = c.id) FROM main.suite_customers AS c',
        'sqlite',
      ),
    ).toEqual([
      { schema: null, table: 'suite_orders', alias: 'o' },
      { schema: 'main', table: 'suite_customers', alias: 'c' },
    ]);
  });
});
