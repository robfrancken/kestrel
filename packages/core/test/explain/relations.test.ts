import { describe, expect, it } from 'vitest';

import { fillRelations, fullScanRelations, relationKey } from '#core/explain/relations';

import { chain, node, nodes, planOf, tableRef } from './support';

// Relation refs on a driver's plan (WP 5.9 plan, Task E1): the connection id set, a null database filled from the
// session's, and the distinct full-scan relations whose sizes the highlights look up.

describe('fillRelations', () => {
  it("sets the connection id, and fills a null database from the session's", () => {
    const plan = planOf(
      node('n1', { relation: tableRef('a') }, [node('n2', { relation: tableRef('b', 'other') }), node('n3')]),
    );
    const filled = fillRelations(plan, 'c1', 'app');
    expect(nodes(filled.root).map((n) => n.relation)).toEqual([
      { ...tableRef('a', 'app'), connectionId: 'c1' },
      { ...tableRef('b', 'other'), connectionId: 'c1' },
      null,
    ]);
    // The driver's plan is left as it was.
    expect(plan.root.relation?.connectionId).toBe('');
  });

  it('keeps a null database where the session has none', () => {
    const filled = fillRelations(planOf(node('n1', { relation: tableRef('a') })), 'c1', null);
    expect(filled.root.relation).toEqual({ ...tableRef('a'), connectionId: 'c1' });
  });

  it('walks a deep plan without recursion', () => {
    expect(nodes(fillRelations(planOf(chain(50_000)), 'c1', 'app').root)).toHaveLength(50_000);
  });
});

describe('fullScanRelations', () => {
  it('lists each full-scanned relation once, in pre-order', () => {
    const plan = planOf(
      node('n1', {}, [
        node('n2', { fullScan: true, relation: tableRef('a') }),
        node('n3', { fullScan: false, relation: tableRef('b') }),
        node('n4', { fullScan: true, relation: tableRef('a') }),
        node('n5', { fullScan: null, relation: tableRef('c') }),
        node('n6', { fullScan: true, relation: tableRef('d', 'other') }),
        node('n7', { fullScan: true }),
      ]),
    );
    expect(fullScanRelations(plan).map((ref) => ref.name)).toEqual(['a', 'd']);
  });

  it('looks up at most 20', () => {
    const plan = planOf(
      node(
        'n0',
        {},
        Array.from({ length: 30 }, (_, i) =>
          node(`n${i + 1}`, { fullScan: true, relation: tableRef(`t${i}`) }),
        ),
      ),
    );
    expect(fullScanRelations(plan)).toHaveLength(20);
  });
});

describe('relationKey', () => {
  it("tells apart names that only a '.' would join", () => {
    expect(relationKey({ ...tableRef('b.c'), database: 'a' })).not.toBe(
      relationKey({ ...tableRef('c'), database: 'a', schema: 'b' }),
    );
  });
});
