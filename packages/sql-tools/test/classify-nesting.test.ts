import { describe, expect, it } from 'vitest';

import { classify } from '../src/classify';
import type { SqlDialect } from '../src/types';

// Hostile nesting (security review of #438): the MCP bridge takes 100 KB of SQL, so the classifier must read deep
// statement sources, COPY (…) and WITH … AS (…) in time and memory proportional to the input. Past 32 levels of
// nested statements it stops looking and calls the statement unknown.

const cpuMs = (sql: string, dialect: SqlDialect): number => {
  const started = process.cpuUsage();
  classify(sql, dialect);
  const cpu = process.cpuUsage(started);
  return (cpu.user + cpu.system) / 1000;
};

const nested = (n: number, open: string, inner: string, close: string): string =>
  open.repeat(n) + inner + close.repeat(n);

const CASES: { name: string; sql: (n: number) => string; n: number }[] = [
  {
    name: 'a statement source in thousands of parentheses',
    sql: (n) => `SELECT * FROM [${nested(n, '(', 'DELETE FROM t RETURNING id', ')')}]`,
    n: 16_000,
  },
  {
    name: 'statement sources nested deep',
    sql: (n) => `SELECT * FROM ${nested(n, '[', 'SELECT 1', ']')}`,
    n: 16_000,
  },
  {
    name: 'parentheses and sources nested deep',
    sql: (n) => `SELECT ${nested(n, '([ ', '1', ' ])')}`,
    n: 16_000,
  },
  { name: 'COPY (…) nested deep', sql: (n) => nested(n, 'COPY (', 'SELECT 1', ') TO STDOUT'), n: 4_000 },
  {
    name: 'many statement sources side by side',
    sql: (n) => `SELECT * FROM ${Array.from({ length: n }, () => '[SELECT 1]').join(', ')}`,
    n: 16_000,
  },
  {
    name: 'WITH … AS (…) nested deep',
    sql: (n) => nested(n, 'WITH a AS (', 'SELECT 1', ') SELECT 1'),
    n: 4_000,
  },
];

describe('classifying hostile nesting in linear time (security review of #438)', () => {
  it.each(CASES)('reads $name in time proportional to its length', ({ sql, n }) => {
    cpuMs(sql(n / 16), 'cockroachdb'); // warm up
    const small = cpuMs(sql(n / 4), 'cockroachdb');
    const large = cpuMs(sql(n), 'cockroachdb');
    expect(large).toBeLessThan(Math.max(small, 5) * 12);
    expect(large).toBeLessThan(2000);
  });

  it.each(CASES.filter((item) => item.name !== 'many statement sources side by side'))(
    'calls $name unknown, never a read',
    ({ sql, n }) => {
      expect(classify(sql(n), 'cockroachdb').kind).toBe('unknown');
    },
  );

  it('still reads statement sources and CTEs nested a few levels deep', () => {
    const sources = nested(30, '[SELECT * FROM ', '[SELECT 1]', ']');
    expect(classify(`SELECT * FROM ${sources}`, 'cockroachdb').kind).toBe('read');
    expect(classify(nested(30, 'WITH a AS (', 'SELECT 1', ') SELECT 1'), 'postgres').kind).toBe('read');
    expect(classify(`SELECT * FROM [${nested(30, '(', 'SELECT 1', ')')}]`, 'cockroachdb').kind).toBe('read');
  });

  it('finds a write 30 levels down', () => {
    const sql = `SELECT * FROM ${nested(30, '[SELECT * FROM ', '[DELETE FROM t RETURNING id]', ']')}`;
    expect(classify(sql, 'cockroachdb')).toMatchObject({
      kind: 'write',
      reasons: ['missingWhere', 'deleteAll'],
    });
  });

  it('reads a WHERE condition in more than 32 parentheses as trivially true', () => {
    const where = (n: number) => `DELETE FROM t WHERE ${nested(n, '(', 'id = 1', ')')}`;
    expect(classify(where(32), 'postgres').reasons).toEqual([]);
    expect(classify(where(33), 'postgres').reasons).toEqual(['missingWhere', 'deleteAll']);
  });
});
