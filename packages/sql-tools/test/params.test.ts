import { PARAMETER_STYLES, QUERY_PARAM_KEY_PATTERN } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { RULES } from '../src/dialects';
import { findParameters } from '../src/params';
import { PARAM_CASES } from './params-cases';

// findParameters (WP 5.13, PARAM-1): the corpus in cases.ts, and the invariants every result keeps.

describe('findParameters', () => {
  it('has a corpus of at least 100 cases, with unique names per dialect', () => {
    expect(PARAM_CASES.length).toBeGreaterThanOrEqual(100);
    const names = PARAM_CASES.map((one) => `${one.dialect} › ${one.name}`);
    expect(new Set(names).size).toBe(names.length);
  });

  for (const one of PARAM_CASES) {
    it(`${one.dialect} › ${one.name}`, () => {
      const found = findParameters(one.sql, one.dialect, one.styles);
      expect(found.map((p) => [p.text, p.key, p.style])).toEqual(one.found);
      let last = -1;
      for (const p of found) {
        expect(one.sql.slice(p.start, p.end)).toBe(p.text);
        expect(p.key).toMatch(QUERY_PARAM_KEY_PATTERN);
        expect(p.start).toBeGreaterThan(last);
        last = p.start;
      }
    });
  }

  it('looks for every style when none are given', () => {
    expect(findParameters('SELECT :a, $1, ?, ${b}', 'postgres')).toEqual(
      findParameters('SELECT :a, $1, ?, ${b}', 'postgres', PARAMETER_STYLES),
    );
  });

  it('reads ? as an operator only where the dialect has one', () => {
    // CockroachDB has jsonb's `?` operators too (WP 5.6), and ClickHouse its ternary `cond ? a : b` (WP 5.5).
    const operators = ['postgres', 'cockroachdb', 'clickhouse'];
    for (const [dialect, rules] of Object.entries(RULES))
      expect(rules.questionMarkOperator, dialect).toBe(operators.includes(dialect));
  });

  it('finds nothing in an empty text', () => {
    expect(findParameters('', 'postgres')).toEqual([]);
  });
});
