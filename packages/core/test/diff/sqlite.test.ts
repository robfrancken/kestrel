import { splitStatements } from '@suite/sql-tools';
import { describe, expect, it } from 'vitest';

import { summary } from './models';
import { twoFiles } from './sqlite-files';

// Schema diff on two real SQLite files, in process (WP 5.12, DIFF-1 for SQLite): compare, apply the whole diff through
// the gate, and compare again to find nothing. SQLite rebuilds a table for a key or check change.

const SOURCE = [
  'CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT)',
  `CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
     total REAL CHECK (total >= 0), note TEXT)`,
  'CREATE INDEX orders_customer_idx ON orders (customer_id)',
  'CREATE TABLE audit (id INTEGER PRIMARY KEY, action TEXT NOT NULL)',
  'CREATE VIEW order_totals AS SELECT customer_id, sum(total) AS total FROM orders GROUP BY customer_id',
  "CREATE TRIGGER orders_audit AFTER INSERT ON orders BEGIN INSERT INTO audit (action) VALUES ('order'); END",
];

const TARGET = [
  'CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE)',
  'CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers (id), total REAL, legacy TEXT)',
  'CREATE TABLE legacy (id INTEGER PRIMARY KEY)',
];

describe('schema diff on SQLite', () => {
  it('finds every kind of difference between two files, and the script removes them all', async () => {
    const { compare, script, apply } = await twoFiles(SOURCE, TARGET);
    const diff = await compare();
    expect(summary(diff)).toEqual([
      'table:added:audit',
      'table:changed:customers',
      'column:added:name',
      'table:removed:legacy',
      'table:changed:orders',
      'column:removed:legacy',
      'column:added:note',
      'index:added:orders_customer_idx',
      // The driver names an unnamed check itself.
      'constraint:added:orders_check_1',
      'foreignKey:changed:orders_fk_1',
      'trigger:added:orders_audit',
      'view:added:order_totals',
    ]);
    const scripted = await script(diff);
    // The rebuild brings its own transaction control.
    expect(scripted.transactional).toBe(false);
    expect(splitStatements(scripted.text, 'sqlite').map((s) => s.text.trim())).toEqual(
      scripted.statements.map((s) => s.trim()),
    );
    await expect(apply(diff)).resolves.toEqual({ status: 'done', executed: scripted.statements.length });
    expect(summary(await compare())).toEqual([]);
  });
});
