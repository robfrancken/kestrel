import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { ExplainPlanSchema, type ExplainNode, type ExplainPlan } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { normalizePg } from '../src/explain/normalize';

// The Postgres plan normaliser (WP 5.9 plan, Task D1): EXPLAIN (FORMAT JSON, VERBOSE[, ANALYZE, BUFFERS]) output into
// ExplainPlan. explain/raw/ holds the server's text for the fixture queries (see its README); explain/golden/ the
// normalised plans.

const RAW = path.join(import.meta.dirname, 'explain', 'raw');
const read = (name: string): string => readFileSync(path.join(RAW, name), 'utf8');
const analyzedName = (name: string): boolean => name.endsWith('-analyze.txt');

/** Every node, in pre-order. */
function nodes(root: ExplainNode): ExplainNode[] {
  const found: ExplainNode[] = [];
  const visit = (node: ExplainNode): void => {
    found.push(node);
    node.children.forEach(visit);
  };
  visit(root);
  return found;
}

/** One plan node as the server writes it, wrapped as EXPLAIN (FORMAT JSON) returns it. */
const wrap = (plan: object, extra: object = {}): string => JSON.stringify([{ Plan: plan, ...extra }]);

describe('normalizePg', () => {
  const captures = readdirSync(RAW).filter((name) => name.endsWith('.txt'));

  it('has a capture of every fixture query on 14 and 18', () => {
    for (const version of ['pg14', 'pg18'])
      for (const name of [
        'point',
        'point-analyze',
        'scan',
        'scan-analyze',
        'join',
        'join-analyze',
        'write',
        'spill-analyze',
        'never-analyze',
      ])
        expect(captures, `${version}-${name}`).toContain(`${version}-${name}.txt`);
  });

  it.each(captures)('normalises %s as its golden file', async (name) => {
    const text = read(name);
    const plan = normalizePg(text, analyzedName(name));
    expect(ExplainPlanSchema.parse(plan)).toEqual(plan);
    expect(plan.raw).toEqual({ format: 'json', text });
    expect(plan.highlights).toEqual([]);
    const { raw: _raw, ...rest } = plan;
    void _raw;
    await expect(`${JSON.stringify(rest, null, 2)}\n`).toMatchFileSnapshot(
      `explain/golden/${name.replace(/\.txt$/, '.plan.golden')}`,
    );
  });

  it('maps each node of a join, in pre-order', () => {
    const plan = normalizePg(read('pg18-join-analyze.txt'), true);
    const all = nodes(plan.root);
    expect(all.map((n) => [n.id, n.type])).toEqual([
      ['n1', 'Sort'],
      ['n2', 'Aggregate'],
      ['n3', 'Hash Join'],
      ['n4', 'Seq Scan'],
      ['n5', 'Hash'],
      ['n6', 'Seq Scan'],
    ]);
    const [sort, aggregate, join, orders, hash, customers] = all as [
      ExplainNode,
      ExplainNode,
      ExplainNode,
      ExplainNode,
      ExplainNode,
      ExplainNode,
    ];
    expect(sort.detail).toBe('(count(*)) DESC');
    expect(aggregate.detail).toBe('c.name');
    expect(join.detail).toBe('(o.customer_id = c.id)');
    expect(orders.relation).toEqual({
      connectionId: '',
      database: null,
      schema: 'public',
      name: 'suite_orders',
      kind: 'table',
    });
    expect([orders.fullScan, customers.fullScan, join.fullScan]).toEqual([true, true, false]);
    // Spilling is known only where the engine reports memory: a sort, a hash, a hashed aggregate.
    expect(all.map((n) => n.spilled)).toEqual([false, false, null, null, false, null]);
    expect(hash.relation).toBeNull();
    expect(orders.buffers).toEqual({ hit: 1, read: 0, written: 0 });
    // Keys that became fields aren't repeated in `extra`; the engine's other properties are, as they come.
    for (const key of ['Output', 'Node Type', 'Plan Rows', 'Actual Loops', 'Shared Hit Blocks'])
      expect(orders.extra, key).not.toHaveProperty([key]);
    expect(orders.extra).toMatchObject({ Alias: 'o', 'Plan Width': expect.any(Number) as number });
    expect(sort.extra['Sort Method']).toBe('quicksort');
    expect(plan.planningMs).toBeGreaterThan(0);
    expect(plan.executionMs).toBeGreaterThan(0);
  });

  it('plans only: no actual numbers, no timings, no buffers', () => {
    const plan = normalizePg(read('pg14-join.txt'), false);
    expect(plan.analyzed).toBe(false);
    expect([plan.planningMs, plan.executionMs]).toEqual([null, null]);
    for (const node of nodes(plan.root)) {
      expect([node.actualRows, node.loops, node.actualTimeMs, node.buffers, node.spilled]).toEqual([
        null,
        null,
        null,
        null,
        null,
      ]);
      expect(node.estimatedRows).not.toBeNull();
      expect(node.totalCost).not.toBeNull();
    }
  });

  it('times a node over all its loops', () => {
    const text = wrap({
      'Node Type': 'Index Scan',
      'Relation Name': 'suite_orders',
      Schema: 'public',
      'Plan Rows': 1,
      'Actual Total Time': 0.25,
      'Actual Rows': 1,
      'Actual Loops': 4,
    });
    expect(normalizePg(text, true).root).toMatchObject({ actualRows: 1, loops: 4, actualTimeMs: 1 });
  });

  it('a sort that spills is marked', () => {
    const plan = normalizePg(read('pg14-spill-analyze.txt'), true);
    expect(plan.root).toMatchObject({ type: 'Sort', spilled: true });
    expect(plan.root.extra['Sort Space Type']).toBe('Disk');
    expect(normalizePg(read('pg18-spill-analyze.txt'), true).root.spilled).toBe(true);
    const hash = wrap({ 'Node Type': 'Hash', 'Hash Batches': 4, 'Actual Loops': 1 });
    expect(normalizePg(hash, true).root.spilled).toBe(true);
    const aggregate = wrap({ 'Node Type': 'Aggregate', 'HashAgg Batches': 5, 'Actual Loops': 1 });
    expect(normalizePg(aggregate, true).root.spilled).toBe(true);
  });

  it('never-executed nodes have zero loops', () => {
    for (const name of ['pg14-never-analyze.txt', 'pg18-never-analyze.txt']) {
      const [result, scan] = nodes(normalizePg(read(name), true).root) as [ExplainNode, ExplainNode];
      expect(result.loops, name).toBe(1);
      expect([scan.actualRows, scan.loops, scan.actualTimeMs], name).toEqual([0, 0, 0]);
    }
    // Postgres prints the zeros itself; a node with no actual numbers at all has unknown ones.
    expect(normalizePg(wrap({ 'Node Type': 'Seq Scan' }), true).root).toMatchObject({
      actualRows: null,
      loops: null,
      actualTimeMs: null,
    });
  });

  it('names a parallel-aware node as Postgres does', () => {
    const text = wrap({ 'Node Type': 'Seq Scan', 'Parallel Aware': true, 'Relation Name': 'suite_big' });
    expect(normalizePg(text, false).root).toMatchObject({ type: 'Parallel Seq Scan', fullScan: true });
  });

  it('a __proto__ key in the plan stays data', () => {
    const text =
      '[{"Plan": {"Node Type": "Result", "__proto__": "polluted", "constructor": 1, "Plans": [' +
      '{"Node Type": "Seq Scan", "__proto__": {"polluted": true}}]}}]';
    const { root } = normalizePg(text, false);
    expect(Object.getPrototypeOf(root.extra)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(root.extra, '__proto__')?.value).toBe('polluted');
    expect(root.extra['constructor']).toBe(1);
    // An object value isn't a scalar: it is left out, so it can't become a prototype either.
    const [child] = root.children as [ExplainNode];
    expect(Object.getPrototypeOf(child.extra)).toBe(Object.prototype);
    expect(Object.keys(child.extra)).toEqual([]);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('keeps hostile values out of the numbers', () => {
    const text = wrap({
      'Node Type': 'Seq Scan',
      'Plan Rows': 'lots',
      'Total Cost': -1,
      'Startup Cost': Number.MAX_VALUE,
      'Actual Rows': null,
      'Actual Loops': 2,
      'Shared Hit Blocks': '9',
    });
    const { root } = normalizePg(text, true);
    expect([root.estimatedRows, root.totalCost, root.startupCost, root.actualRows]).toEqual([
      null,
      null,
      Number.MAX_VALUE,
      null,
    ]);
    expect(root.buffers).toBeNull();
  });

  it('builds a deep plan without recursing', () => {
    // Built as text: JSON.stringify itself recurses.
    const levels = 20_000;
    const text = `[{"Plan": ${'{"Node Type": "Limit", "Plans": ['.repeat(levels)}{"Node Type": "Seq Scan"}${']}'.repeat(levels)}}]`;
    const normalized: ExplainPlan = normalizePg(text, false);
    let depth = 1;
    for (let node = normalized.root; node.children[0]; node = node.children[0]) depth++;
    expect(depth).toBe(20_001);
  });

  it('refuses output that is not a plan, without echoing it', () => {
    for (const text of ['not json {secret}', '[]', '{}', '[{"Plan": 1}]', '[{"Plan": {"Plans": 3}}]'])
      expect(() => normalizePg(text, false), text).toThrow(
        expect.objectContaining({
          code: 'INTERNAL',
          message: expect.not.stringContaining('secret') as unknown as string,
        }),
      );
  });
});
