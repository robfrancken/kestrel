import { describe, expect, it } from 'vitest';

import { retarget } from '#core/diff/retarget';
import { referencedNames, sameDefinition, unqualified } from '#core/diff/tokens';

// Token-level comparison, the dependency scan and retargeting (WP 5.12 §2.3, §2.4): strings and comments are never
// read as names or rewritten.

describe('sameDefinition', () => {
  const cases: [string, string, string, boolean, boolean][] = [
    ['whitespace, with the flag', 'SELECT a,\n  b FROM t', 'select a, b from t', true, true],
    ['whitespace, without it', 'SELECT a,\n  b FROM t', 'SELECT a, b FROM t', false, false],
    ['a comment, with the flag', 'SELECT a -- why\nFROM t', 'SELECT a FROM t', true, true],
    ['keyword case, without the flag', 'select a from t', 'SELECT a FROM t', false, true],
    ['a trailing semicolon', 'SELECT 1;', 'SELECT 1', false, true],
    ['a changed string literal', "SELECT 'a'", "SELECT 'A'", true, false],
    ['a changed identifier', 'SELECT a FROM t', 'SELECT b FROM t', true, false],
  ];
  for (const [name, a, b, ignoreWhitespace, same] of cases)
    it(name, () => expect(sameDefinition(a, b, 'postgres', ignoreWhitespace)).toBe(same));
});

describe('referencedNames', () => {
  it('finds plain and quoted identifiers, never words in strings or comments', () => {
    const names = referencedNames(
      `CREATE VIEW v AS SELECT o.total FROM "Orders" o JOIN customers c ON true WHERE note = 'invoices' -- refunds`,
      'postgres',
    );
    for (const name of ['v', 'Orders', 'customers', 'total']) expect(names.has(name)).toBe(true);
    for (const name of ['invoices', 'refunds', 'orders']) expect(names.has(name)).toBe(false);
  });

  it('reads MySQL backtick names', () => {
    expect(referencedNames('SELECT * FROM `shop`.`orders`', 'mysql').has('orders')).toBe(true);
  });
});

describe('unqualified', () => {
  it("drops the scope's own qualifier, in names and in regclass strings", () => {
    expect(unqualified(`nextval('staging.x_seq'::regclass)`, 'staging', 'postgres')).toBe(
      `nextval('x_seq'::regclass)`,
    );
    expect(unqualified(`'new'::"staging".order_status`, 'staging', 'postgres')).toBe(`'new'::order_status`);
    expect(unqualified(`other.f(x)`, 'staging', 'postgres')).toBe(`other.f(x)`);
    expect(unqualified(`f(x)`, null, 'postgres')).toBe(`f(x)`);
  });
});

describe('retarget', () => {
  it('rewrites the source qualifier to the target one', () => {
    expect(retarget('CREATE FUNCTION app.add() RETURNS int', 'app', 'staging', 'postgres').sql).toBe(
      'CREATE FUNCTION staging.add() RETURNS int',
    );
    expect(retarget('SELECT * FROM "app"."orders"', 'app', 'staging', 'postgres').sql).toBe(
      'SELECT * FROM "staging"."orders"',
    );
  });

  it('leaves strings and comments alone, and says when a string still names the source', () => {
    const out = retarget("SELECT 'app.x' -- app.y\nFROM app.t", 'app', 'staging', 'postgres');
    expect(out.sql).toBe("SELECT 'app.x' -- app.y\nFROM staging.t");
    expect(out.bodyMentions).toBe(true);
    expect(retarget('SELECT 1 FROM app.t', 'app', 'staging', 'postgres').bodyMentions).toBe(false);
  });

  it('quotes a target name that needs it, in the dialect of the text', () => {
    expect(retarget('SELECT * FROM `shop`.`orders`', 'shop', 'shop 2', 'mysql').sql).toBe(
      'SELECT * FROM `shop 2`.`orders`',
    );
    expect(retarget('SELECT * FROM app.orders', 'app', 'Staging', 'postgres').sql).toBe(
      'SELECT * FROM "Staging".orders',
    );
  });

  it('is a no-op for the same name or no qualifier', () => {
    expect(retarget('SELECT * FROM app.t', 'app', 'app', 'postgres').sql).toBe('SELECT * FROM app.t');
    expect(retarget('SELECT * FROM t', null, 'x', 'sqlite').sql).toBe('SELECT * FROM t');
  });

  it("doesn't take a column of the same name for a qualifier", () => {
    expect(retarget('SELECT app FROM app.t', 'app', 'staging', 'postgres').sql).toBe(
      'SELECT app FROM staging.t',
    );
  });
});
