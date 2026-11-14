import { describe, expect, it } from 'vitest';

import { costliest, flatten, planJson, selfTimeMs, share } from '../model';
import { analyzedPlan, node, plan } from './fixtures';

// WP 5.9 plan Task F1b: the plan view's model, its rows in tree order, self time and the share bars.

describe('flatten', () => {
  it('lists the nodes in tree order with their depth, parent and whether they have children', () => {
    const rows = flatten(analyzedPlan().root, new Set());
    expect(rows.map((r) => [r.node.id, r.depth, r.parentId, r.hasChildren])).toEqual([
      ['n1', 0, null, true],
      ['n2', 1, 'n1', true],
      ['n3', 2, 'n2', false],
      ['n4', 2, 'n2', false],
    ]);
  });

  it('leaves out the children of a collapsed node', () => {
    const rows = flatten(analyzedPlan().root, new Set(['n2']));
    expect(rows.map((r) => r.node.id)).toEqual(['n1', 'n2']);
  });
});

describe('selfTimeMs', () => {
  it('is the total less the children’s totals', () => {
    const root = analyzedPlan().root;
    const join = root.children[0];
    if (!join) throw new Error('no join');
    expect(selfTimeMs(join)).toBeCloseTo(58.6 - 22.4 - 30.1);
    expect(selfTimeMs(root)).toBeCloseTo(61.2 - 58.6);
  });

  it('is never below 0, and null without a time', () => {
    expect(selfTimeMs(node('a', { actualTimeMs: 5 }, [node('b', { actualTimeMs: 9 })]))).toBe(0);
    expect(selfTimeMs(node('a'))).toBeNull();
  });
});

describe('share', () => {
  it('is a fraction of the root’s time, or of its cost', () => {
    const p = analyzedPlan();
    const scan = p.root.children[0]?.children[0];
    if (!scan) throw new Error('no scan');
    expect(share(scan, 'time', p)).toBeCloseTo(22.4 / 61.2);
    expect(share(scan, 'cost', p)).toBeCloseTo(1_100 / 1_520);
    expect(share(p.root, 'time', p)).toBe(1);
  });

  it('falls back to cost without ANALYZE, and is 0 without numbers', () => {
    const child = node('b', { totalCost: 25 });
    const planned = plan(node('a', { totalCost: 100 }, [child]));
    expect(share(child, 'time', planned)).toBe(0.25);
    const bare = plan(node('a', {}, [node('b')]));
    expect(share(bare.root.children[0] ?? bare.root, 'cost', bare)).toBe(0);
  });
});

describe('planJson', () => {
  it('is the whole plan, raw text included, pretty-printed', () => {
    const p = analyzedPlan();
    const json = planJson(p);
    expect(JSON.parse(json)).toEqual(p);
    expect(json).toContain('\n  "raw"');
  });
});

// UI-15 (board NebPlan): the step where the time goes, for the plan's notice and its amber bar.
describe('costliest', () => {
  it('is the step with the largest own share, by time or by cost', () => {
    const p = analyzedPlan();
    expect(costliest(p, 'time')?.node.id).toBe('n4');
    expect(costliest(p, 'time')?.share).toBeCloseTo(30.1 / 61.2);
    expect(costliest(p, 'cost')?.node.id).toBe('n3');
    expect(costliest(p, 'cost')?.share).toBeCloseTo(1_100 / 1_520);
  });

  it('uses cost without ANALYZE, and is null without numbers', () => {
    const planned = plan(node('a', { totalCost: 100 }, [node('b', { totalCost: 70 })]));
    expect(costliest(planned, 'time')?.node.id).toBe('b');
    expect(costliest(plan(node('a', {}, [node('b')])), 'cost')).toBeNull();
  });
});
