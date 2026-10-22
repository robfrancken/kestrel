import type { CellValue, QueryParams, StatementSummary } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';
import { classify, splitStatements, type SqlDialect } from '@suite/sql-tools';
import { describe, expect, it, vi } from 'vitest';

import { planParameters, redactParamValues } from '#core/runtime/query/params';

// planParameters (WP 5.13, plan §2.5): each statement rewritten to the driver's own placeholders, its values passed
// beside it, never written into the SQL. Only a driver without parameterStyle gets literals.

const STYLES = ['colonName', 'dollarNumber', 'questionMark', 'dollarBrace'] as const;

function statementsOf(sql: string, dialect: SqlDialect): StatementSummary[] {
  return splitStatements(sql, dialect).map((range, index) => ({
    index,
    sql: range.text,
    start: range.start,
    end: range.end,
    classification: classify(range.text, dialect),
  }));
}

function plan(sql: string, params: QueryParams, sqlDialect: SqlDialect = 'postgres') {
  return {
    plan: planParameters({ sql, sqlDialect, styles: STYLES, params }),
    statements: statementsOf(sql, sqlDialect),
  };
}

/** A dialect with this placeholder style whose literal() must not be called. */
const binding = (parameterStyle: 'dollarNumber' | 'questionMark') => ({
  parameterStyle,
  literal: vi.fn((): string => {
    throw new Error('a bound value went through literal()');
  }),
});

const quoting: Pick<Dialect, 'parameterStyle' | 'literal'> = {
  literal: (value) =>
    typeof value === 'string' ? `'${value.replaceAll("'", "''")}'` : JSON.stringify(value),
};

const SQL = 'SELECT * FROM t WHERE a = :x AND b = :y OR c = :x';
const VALUES = { x: "Ada's secret", y: 42 };

describe('planParameters', () => {
  it('numbers each key once for dollarNumber, and writes no value into the SQL', () => {
    const { plan: p, statements } = plan(SQL, VALUES);
    const dialect = binding('dollarNumber');
    const bound = p.bind(statements[0] as StatementSummary, dialect);
    expect(bound.sql).toBe('SELECT * FROM t WHERE a = $1 AND b = $2 OR c = $1');
    expect(bound.values).toEqual(["Ada's secret", 42]);
    expect(bound.inlined).toBe(false);
    expect(bound.sql).not.toContain('Ada');
    expect(dialect.literal).not.toHaveBeenCalled();
  });

  it('repeats values for questionMark, and writes no value into the SQL', () => {
    const { plan: p, statements } = plan(SQL, VALUES, 'mysql');
    const dialect = binding('questionMark');
    const bound = p.bind(statements[0] as StatementSummary, dialect);
    expect(bound.sql).toBe('SELECT * FROM t WHERE a = ? AND b = ? OR c = ?');
    expect(bound.values).toEqual(["Ada's secret", 42, "Ada's secret"]);
    expect(bound.sql).not.toContain('Ada');
    expect(dialect.literal).not.toHaveBeenCalled();
  });

  it('only ever writes placeholders for a binding driver, whatever the values hold', () => {
    const hostile: CellValue[] = [
      "'; DROP TABLE t; --",
      '$1',
      '?',
      ':x',
      null,
      { $t: 'json', v: '{"a":"\'"}' },
    ];
    for (const style of ['dollarNumber', 'questionMark'] as const)
      for (const value of hostile) {
        const { plan: p, statements } = plan('SELECT :v, ?, ${w}', { v: value, '1': value, w: value });
        const bound = p.bind(statements[0] as StatementSummary, binding(style));
        expect(bound.sql, `${style} ${JSON.stringify(value)}`).toMatch(
          style === 'dollarNumber' ? /^SELECT \$1, \$2, \$3$/ : /^SELECT \?, \?, \?$/,
        );
        expect(bound.values).toEqual([value, value, value]);
      }
  });

  it('counts bare ? across statements', () => {
    const { plan: p, statements } = plan('SELECT ?; SELECT ?', { '1': 'a', '2': 'b' }, 'sqlite');
    expect(p.bind(statements[1] as StatementSummary, binding('questionMark'))).toMatchObject({
      sql: 'SELECT ?',
      values: ['b'],
    });
  });

  it('leaves a statement without parameters alone', () => {
    const { plan: p, statements } = plan('SELECT 1; SELECT :a', { a: 1 });
    expect(p.bind(statements[0] as StatementSummary, binding('dollarNumber'))).toMatchObject({
      sql: 'SELECT 1',
      values: undefined,
      inlined: false,
    });
  });

  it('inlines with literal() only for a driver without parameterStyle, and says so', () => {
    const { plan: p, statements } = plan(SQL, VALUES);
    const bound = p.bind(statements[0] as StatementSummary, quoting);
    expect(bound.sql).toBe("SELECT * FROM t WHERE a = 'Ada''s secret' AND b = 42 OR c = 'Ada''s secret'");
    expect(bound).toMatchObject({ inlined: true, values: undefined });
  });

  it('refuses an inlined statement that no longer classifies as the original', () => {
    const { plan: p, statements } = plan('SELECT :a', { a: 1 });
    const broken = { literal: () => '1; DROP TABLE t' };
    expect(() => p.bind(statements[0] as StatementSummary, broken)).toThrow(
      expect.objectContaining({ code: 'INTERNAL', data: { reason: 'inlineChangedStatement' } }),
    );
  });

  it("maps an error offset in the rewritten statement back to the user's text", () => {
    const { plan: p, statements } = plan('SELECT :customer_id, 1/0', { customer_id: 1 });
    const bound = p.bind(statements[0] as StatementSummary, binding('dollarNumber'));
    expect(bound.sql).toBe('SELECT $1, 1/0');
    expect(bound.originalOffset(11)).toBe(21);
  });

  it('refuses a missing value before anything runs', () => {
    expect(() => plan(SQL, { x: 1 })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'missingParameter', key: 'y' } }),
    );
  });

  it('digests the used values, not unused keys', () => {
    const digest = (params: QueryParams) => plan(SQL, params).plan.digest;
    expect(digest(VALUES)).toMatch(/^[0-9a-f]{64}$/);
    expect(digest({ ...VALUES, unused: 1 })).toBe(digest(VALUES));
    expect(digest({ ...VALUES, y: 43 })).not.toBe(digest(VALUES));
    expect(plan('SELECT 1', { a: 1 }).plan.digest).toBe('');
    expect(plan('SELECT 1', { a: 1 }).plan.used).toEqual({});
  });

  it('finds only the styles it is given', () => {
    const p = planParameters({
      sql: 'SELECT ?, :a',
      sqlDialect: 'postgres',
      styles: ['colonName'],
      params: { a: 1 },
    });
    expect(p.used).toEqual({ a: 1 });
  });
});

describe('redactParamValues', () => {
  it("replaces a secret-looking key's value in a message", () => {
    expect(
      redactParamValues('invalid input syntax for type uuid: "hunter2"', { password: 'hunter2', id: 'abcd' }),
    ).toBe('invalid input syntax for type uuid: "[redacted]"');
  });

  it('leaves other keys and short values alone', () => {
    expect(redactParamValues('bad value "abcd" and "abc"', { id: 'abcd', token: 'abc' })).toBe(
      'bad value "abcd" and "abc"',
    );
  });

  it('redacts a tagged text value too', () => {
    expect(
      redactParamValues('bad 12345678901234567890', { secret: { $t: 'decimal', v: '12345678901234567890' } }),
    ).toBe('bad [redacted]');
  });
});
