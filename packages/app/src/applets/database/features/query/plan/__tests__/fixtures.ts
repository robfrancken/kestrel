import type { ExplainHighlight, ExplainNode, ExplainPlan } from '@suite/contracts';

// Plans for the plan view's tests: small nodes with only what a test sets, and a plan around them.

export function node(
  id: string,
  patch: Partial<ExplainNode> = {},
  children: ExplainNode[] = [],
): ExplainNode {
  return {
    id,
    type: `Step ${id}`,
    relation: null,
    detail: null,
    estimatedRows: null,
    actualRows: null,
    loops: null,
    startupCost: null,
    totalCost: null,
    actualTimeMs: null,
    buffers: null,
    spilled: null,
    fullScan: null,
    extra: {},
    children,
    ...patch,
  };
}

export function plan(root: ExplainNode, patch: Partial<ExplainPlan> = {}): ExplainPlan {
  return {
    engine: 'postgres',
    analyzed: false,
    root,
    planningMs: null,
    executionMs: null,
    raw: { format: 'text', text: 'raw plan' },
    highlights: [],
    truncated: false,
    ...patch,
  };
}

/** A sort over a join of a full scan and a lookup, analyzed, with a highlight on the scan. */
export function analyzedPlan(highlights: ExplainHighlight[] = []): ExplainPlan {
  const scan = node('n3', {
    type: 'Seq Scan',
    relation: { connectionId: 'c1', database: 'shop', schema: 'public', name: 'orders', kind: 'table' },
    estimatedRows: 50_000,
    actualRows: 48_000,
    loops: 1,
    totalCost: 1_100,
    actualTimeMs: 22.4,
    fullScan: true,
  });
  const lookup = node('n4', { type: 'Index Scan', loops: 4_800, totalCost: 0.3, actualTimeMs: 30.1 });
  const join = node('n2', { type: 'Nested Loop', totalCost: 1_480, actualTimeMs: 58.6 }, [scan, lookup]);
  const root = node('n1', { type: 'Sort', totalCost: 1_520, actualTimeMs: 61.2 }, [join]);
  return plan(root, { analyzed: true, planningMs: 0.4, executionMs: 61.5, highlights });
}

/** A plan of `count` nodes: a root with a chain of children ten deep, repeated. */
export function bigPlan(count: number): ExplainPlan {
  const children: ExplainNode[] = [];
  let made = 1;
  while (made < count) {
    let leaf: ExplainNode | null = null;
    for (let depth = 0; depth < 10 && made < count; depth++, made++)
      leaf = node(`b${made}`, { totalCost: 1 }, leaf ? [leaf] : []);
    if (leaf) children.push(leaf);
  }
  return plan(node('b0', { totalCost: 100 }, children));
}
