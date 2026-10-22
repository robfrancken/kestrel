import type { ExplainNode, ExplainPlan } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  ESTIMATE_MISS_MIN_ROWS,
  highlights,
  MANY_LOOPS,
  SEQ_SCAN_LARGE_ROWS,
} from '#core/explain/highlights';
import { relationKey } from '#core/explain/relations';

import { chain, node, planOf, tableRef } from './support';

// The highlight rules (WP 5.9 plan §2.4, Task E1; AC3), on crafted plans: each at, just under and just over its
// threshold.

const FACTOR = 10;
const opts = (relationRows: [string, number][] = []) => ({
  estimateMissFactor: FACTOR,
  relationRows: new Map(relationRows),
});
const kinds = (plan: ExplainPlan, relationRows: [string, number][] = []) =>
  highlights(plan, opts(relationRows)).map(({ nodeId, kind }) => `${nodeId}:${kind}`);
const one = (overrides: Partial<ExplainNode>, analyzed = false) =>
  planOf(node('root', {}, [node('x', overrides)]), { analyzed });

describe('seqScanLarge', () => {
  it.each([
    [SEQ_SCAN_LARGE_ROWS - 1, false],
    [SEQ_SCAN_LARGE_ROWS, true],
    [SEQ_SCAN_LARGE_ROWS + 1, true],
  ])('a full scan estimated at %i rows: %s', (rows, flagged) => {
    expect(kinds(one({ fullScan: true, estimatedRows: rows }))).toEqual(flagged ? ['x:seqScanLarge'] : []);
  });

  it('counts the larger of the estimate and the actual rows, over every loop', () => {
    expect(kinds(one({ fullScan: true, estimatedRows: 10, actualRows: 2_500, loops: 4 }))).toEqual([
      'x:seqScanLarge',
    ]);
    expect(kinds(one({ fullScan: true, estimatedRows: 10, actualRows: 2_499, loops: 4 }))).toEqual([]);
  });

  it("uses the relation's size when the node's own rows are small (a selective filter)", () => {
    const relation = { ...tableRef('big', 'app'), connectionId: 'c1' };
    const plan = one({ fullScan: true, estimatedRows: 5, relation });
    expect(kinds(plan, [[relationKey(relation), SEQ_SCAN_LARGE_ROWS]])).toEqual(['x:seqScanLarge']);
    expect(kinds(plan, [[relationKey(relation), SEQ_SCAN_LARGE_ROWS - 1]])).toEqual([]);
  });

  it('needs fullScan to be true', () => {
    for (const fullScan of [false, null])
      expect(kinds(one({ fullScan, estimatedRows: SEQ_SCAN_LARGE_ROWS * 10 }))).toEqual([]);
  });

  it('has no ratio', () => {
    expect(
      highlights(one({ fullScan: true, estimatedRows: SEQ_SCAN_LARGE_ROWS }), opts())[0]?.ratio,
    ).toBeNull();
  });
});

describe('estimateMiss', () => {
  it('flags an actual 40× the estimate, and 1/40 of it, with the ratio', () => {
    expect(highlights(one({ estimatedRows: 100, actualRows: 4_000 }, true), opts())).toEqual([
      { nodeId: 'x', kind: 'estimateMiss', ratio: 40 },
    ]);
    expect(highlights(one({ estimatedRows: 4_000, actualRows: 100 }, true), opts())).toEqual([
      { nodeId: 'x', kind: 'estimateMiss', ratio: 0.025 },
    ]);
  });

  it.each([
    [100, 999, false],
    [100, 1_000, true],
    [100, 1_001, true],
    [1_000, 101, false],
    [1_000, 100, true],
  ])('estimated %i, actual %i: %s', (estimatedRows, actualRows, flagged) => {
    expect(kinds(one({ estimatedRows, actualRows }, true))).toEqual(flagged ? ['x:estimateMiss'] : []);
  });

  it(`ignores misses under ${ESTIMATE_MISS_MIN_ROWS} rows`, () => {
    expect(kinds(one({ estimatedRows: 1, actualRows: ESTIMATE_MISS_MIN_ROWS - 1 }, true))).toEqual([]);
    expect(kinds(one({ estimatedRows: 1, actualRows: ESTIMATE_MISS_MIN_ROWS }, true))).toEqual([
      'x:estimateMiss',
    ]);
  });

  it('counts an estimate of 0 as 1', () => {
    expect(highlights(one({ estimatedRows: 0, actualRows: 500 }, true), opts())[0]?.ratio).toBe(500);
  });

  it('needs ANALYZE and both counts', () => {
    expect(kinds(one({ estimatedRows: 100, actualRows: 4_000 }, false))).toEqual([]);
    expect(kinds(one({ estimatedRows: null, actualRows: 4_000 }, true))).toEqual([]);
    expect(kinds(one({ estimatedRows: 100, actualRows: null }, true))).toEqual([]);
  });

  it('uses the factor from the settings', () => {
    const plan = one({ estimatedRows: 100, actualRows: 400 }, true);
    expect(highlights(plan, { ...opts(), estimateMissFactor: 4 })).toHaveLength(1);
    expect(highlights(plan, { ...opts(), estimateMissFactor: 5 })).toHaveLength(0);
  });
});

describe('sortSpill', () => {
  it('flags a spilled sort or hash, and nothing else', () => {
    expect(kinds(one({ spilled: true }))).toEqual(['x:sortSpill']);
    expect(kinds(one({ spilled: false }))).toEqual([]);
    expect(kinds(one({ spilled: null }))).toEqual([]);
  });
});

describe('manyLoops', () => {
  it.each([
    [MANY_LOOPS - 1, false],
    [MANY_LOOPS, true],
  ])('a node that loops %i times under a node that runs once: %s', (loops, flagged) => {
    expect(kinds(planOf(node('root', { loops: 1 }, [node('x', { loops })])))).toEqual(
      flagged ? ['x:manyLoops'] : [],
    );
  });

  it('flags only the top of a repeated subtree', () => {
    const plan = planOf(
      node('root', { loops: 1 }, [
        node('x', { loops: 4_800 }, [node('y', { loops: 4_800 }, [node('z', { loops: 9_600 })])]),
      ]),
    );
    expect(kinds(plan)).toEqual(['x:manyLoops', 'z:manyLoops']);
  });

  it('counts a root without a parent as under one loop', () => {
    expect(kinds(planOf(node('root', { loops: MANY_LOOPS })))).toEqual(['root:manyLoops']);
  });
});

describe('highlights', () => {
  it('lists highlights in pre-order, each node in kind order', () => {
    const plan = planOf(
      node('root', { loops: 1 }, [
        node('a', { fullScan: true, estimatedRows: 20_000, spilled: true, loops: 2_000 }),
        node('b', { spilled: true }),
      ]),
    );
    expect(kinds(plan)).toEqual(['a:seqScanLarge', 'a:sortSpill', 'a:manyLoops', 'b:sortSpill']);
  });

  it('walks a deep plan without recursion', () => {
    expect(highlights(planOf(chain(50_000)), opts())).toEqual([]);
  });
});
