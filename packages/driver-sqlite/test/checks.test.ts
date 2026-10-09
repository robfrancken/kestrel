import { describe, expect, it } from 'vitest';

import { checksOf } from '../src/introspect/checks';
import { decodeComment, encodeComment, parseTableSql, unquote } from '../src/introspect/table-sql';

// Parsing the stored CREATE TABLE text with the sql-tools tokenizer (WP 1.3 item 7).

describe('checksOf', () => {
  it('reads column and table checks, with nested parentheses, in order', () => {
    const sql = `CREATE TABLE t (
      a INTEGER CHECK (a > (1 + (2 * 3))),
      b TEXT,
      CHECK (length(b) BETWEEN 1 AND 10)
    )`;
    expect(checksOf('t', sql)).toEqual([
      { name: 't_check_1', expression: 'a > (1 + (2 * 3))' },
      { name: 't_check_2', expression: 'length(b) BETWEEN 1 AND 10' },
    ]);
  });

  it('keeps the names of named constraints, quoted or not', () => {
    const sql = `CREATE TABLE "x" (
      a INT CONSTRAINT a_positive CHECK (a > 0),
      b INT,
      CONSTRAINT "b ""big"" enough" CHECK (b > 100),
      CONSTRAINT [bracketed] CHECK (b < 1000)
    )`;
    expect(checksOf('x', sql).map((c) => c.name)).toEqual(['a_positive', 'b "big" enough', 'bracketed']);
  });

  it('is not fooled by parentheses, commas or keywords inside strings and quoted names', () => {
    const sql = `CREATE TABLE t (
      "check (" TEXT CHECK ("check (" <> 'CHECK (x), y'),
      b TEXT DEFAULT ')'
    )`;
    expect(checksOf('t', sql)).toEqual([{ name: 't_check_1', expression: `"check (" <> 'CHECK (x), y'` }]);
  });

  it('finds no checks in a table without them, or in CREATE TABLE … AS', () => {
    expect(checksOf('t', 'CREATE TABLE t (a, b)')).toEqual([]);
    expect(checksOf('t', 'CREATE TABLE t AS SELECT 1 AS a')).toEqual([]);
  });
});

describe('parseTableSql', () => {
  it('reads generated expressions, collations, foreign key names and comments', () => {
    const parsed = parseTableSql(`CREATE TABLE IF NOT EXISTS main."orders" ( /* What people bought */
      id INTEGER PRIMARY KEY,
      name TEXT COLLATE NOCASE /* shown name */,
      cust INT CONSTRAINT orders_cust_fk REFERENCES customers (id),
      total REAL GENERATED ALWAYS AS (price * (1 + tax)) STORED,
      short AS (substr(name, 1, 3)),
      a INT, b INT,
      CONSTRAINT orders_ab_fk FOREIGN KEY (a, b) REFERENCES pairs (x, y),
      FOREIGN KEY (b) REFERENCES other (z),
      CONSTRAINT one_name UNIQUE (name, cust)
    ) STRICT`);
    expect(parsed.comment).toBe('What people bought');
    expect(parsed.columns.get('name')).toMatchObject({ collation: 'NOCASE', comment: 'shown name' });
    expect(parsed.columns.get('total')).toMatchObject({
      generated: { expression: 'price * (1 + tax)', stored: true },
    });
    expect(parsed.columns.get('short')).toMatchObject({
      generated: { expression: 'substr(name, 1, 3)', stored: false },
    });
    expect(parsed.columns.get('id')).toMatchObject({ generated: null, collation: null, comment: null });
    expect(parsed.foreignKeyNames).toEqual([
      { name: 'orders_cust_fk', columns: ['cust'] },
      { name: 'orders_ab_fk', columns: ['a', 'b'] },
      { name: null, columns: ['b'] },
    ]);
    expect(parsed.uniqueNames).toEqual([{ name: 'one_name', columns: ['name', 'cust'] }]);
  });

  it('round-trips comments that contain the comment terminator', () => {
    const comment = 'ends */ here, and /* nests';
    const sql = `CREATE TABLE t ( ${encodeComment(comment)}\n a INT ${encodeComment('col */')}\n)`;
    expect(parseTableSql(sql).comment).toBe(comment);
    expect(parseTableSql(sql).columns.get('a')?.comment).toBe('col */');
    expect(decodeComment(encodeComment(''))).toBe('');
  });

  it('does not take a column comment for the table comment', () => {
    const parsed = parseTableSql('CREATE TABLE t (a INT /* about a */, b INT)');
    expect(parsed.comment).toBeNull();
    expect(parsed.columns.get('a')?.comment).toBe('about a');
  });
});

describe('unquote', () => {
  it.each([
    ['plain', 'plain'],
    ['"a ""b"""', 'a "b"'],
    ['[x y]', 'x y'],
    ['`q``r`', 'q`r'],
    ["'s'", 's'],
  ])('%s → %s', (quoted, name) => {
    expect(unquote(quoted)).toBe(name);
  });
});
