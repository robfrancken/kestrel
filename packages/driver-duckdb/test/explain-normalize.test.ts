import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { ExplainPlanSchema, type ObjectRef } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { normalizeDuckdb, relationLookup } from '../src/explain/normalize';
import { nodes } from './explain/support';

// The DuckDB plan normaliser (WP 5.4 plan §2.10): EXPLAIN (FORMAT JSON) output into ExplainPlan. explain/raw/ holds
// what DuckDB gave for the fixture queries, captured from the driver's own engine (see its README); explain/golden/
// the normalised plans.

const RAW = path.join(import.meta.dirname, 'explain', 'raw');
const GOLDEN = path.join(import.meta.dirname, 'explain', 'golden');

const ref = (name: string, kind: 'table' | 'view' = 'table'): ObjectRef => ({
  connectionId: '',
  database: 'memory',
  schema: 'main',
  name,
  kind,
});
const relationOf = relationLookup(
  ['suite_customers', 'suite_orders', 'suite_types', 'suite_nokey', 'suite_big'].map((name) => ({
    ref: ref(name),
  })),
);

describe('the captured plans', () => {
  const files = readdirSync(RAW).filter((name) => name.endsWith('.txt'));

  it('has a plain and an analysed plan of each fixture query', () => {
    expect(files.length).toBe(12);
  });

  it.each(files)('normalises %s', async (file) => {
    const plan = normalizeDuckdb(
      readFileSync(path.join(RAW, file), 'utf8').trimEnd(),
      file.includes('.analyze.'),
      relationOf,
    );
    expect(ExplainPlanSchema.parse(plan)).toEqual(plan);
    await expect(`${JSON.stringify({ ...plan, raw: undefined }, null, 2)}\n`).toMatchFileSnapshot(
      path.join(GOLDEN, file.replace(/\.txt$/, '.plan.golden')),
    );
  });
});

describe('normalizeDuckdb', () => {
  const op = (name: string, timing: number, rows: number, children: object[] = [], extra: object = {}) => ({
    operator_name: name,
    operator_type: name,
    operator_timing: timing,
    operator_cardinality: rows,
    extra_info: extra,
    children,
  });
  const analysed = JSON.stringify({
    latency: 0.25,
    children: [
      op('EXPLAIN_ANALYZE', 0, 0, [
        op(
          'HASH_JOIN',
          0.001,
          4,
          [
            op('SEQ_SCAN', 0.002, 100, [], { Table: 'memory.main.suite_big', 'Estimated Cardinality': '90' }),
            op('READ_PARQUET', 0.003, 10, [], {
              Function: 'READ_PARQUET',
              Files: ['a.parquet', 'b.parquet'],
            }),
          ],
          { 'Join Type': 'INNER', Conditions: 'id = id' },
        ),
      ]),
    ],
  });

  it('skips the EXPLAIN_ANALYZE wrapper and sums each node’s time with its children’s, in ms', () => {
    const plan = normalizeDuckdb(analysed, true, relationOf);
    expect(plan).toMatchObject({ engine: 'duckdb', analyzed: true, executionMs: 250, planningMs: null });
    expect(plan.root).toMatchObject({ type: 'HASH_JOIN', actualRows: 4, detail: 'id = id' });
    expect(plan.root.actualTimeMs).toBeCloseTo(6);
    const [scan, parquet] = plan.root.children;
    expect(scan).toMatchObject({
      type: 'SEQ_SCAN',
      relation: ref('suite_big'),
      estimatedRows: 90,
      actualRows: 100,
      fullScan: true,
    });
    expect(scan?.actualTimeMs).toBeCloseTo(2);
    expect(parquet).toMatchObject({
      fullScan: true,
      extra: { Function: 'READ_PARQUET', Files: 'a.parquet, b.parquet' },
    });
    expect(nodes(plan.root).map((n) => n.id)).toEqual(['n1', 'n2', 'n3']);
  });

  it('reads a plain plan, with no rows or times, and puts several roots under one', () => {
    const plain = JSON.stringify([
      { name: 'PROJECTION', children: [], extra_info: { 'Estimated Cardinality': '3' } },
      { name: 'FILTER', children: [], extra_info: { Expression: 'id > 1' } },
    ]);
    const plan = normalizeDuckdb(plain, false, relationOf);
    expect(plan.root).toMatchObject({ type: 'QUERY', actualRows: null, actualTimeMs: null, fullScan: false });
    expect(plan.root.children.map((n) => [n.type, n.estimatedRows, n.detail])).toEqual([
      ['PROJECTION', 3, null],
      ['FILTER', null, 'id > 1'],
    ]);
    expect(plan.executionMs).toBeNull();
  });

  it('refuses what isn’t a plan, without quoting it', () => {
    for (const text of ['not json', '42', '{"children": "x"}', '[{"children": [1]}]'])
      expect(() => normalizeDuckdb(text, false, relationOf), text).toThrow(
        expect.objectContaining({ code: 'INTERNAL', message: expect.not.stringContaining(text) as string }),
      );
  });
});
