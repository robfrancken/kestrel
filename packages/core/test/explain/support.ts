import type { ExplainNode, ExplainPlan, ObjectRef } from '@suite/contracts';

// Crafted plans for the explain tests (WP 5.9 plan, Task E1).

export const tableRef = (name: string, database: string | null = null): ObjectRef => ({
  connectionId: '',
  database,
  schema: null,
  name,
  kind: 'table',
});

/** A node with every count unknown, `overrides` applied. */
export function node(
  id: string,
  overrides: Partial<ExplainNode> = {},
  children: ExplainNode[] = [],
): ExplainNode {
  return {
    id,
    type: 'Node',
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
    ...overrides,
  };
}

export function planOf(root: ExplainNode, overrides: Partial<ExplainPlan> = {}): ExplainPlan {
  return {
    engine: 'postgres',
    analyzed: false,
    root,
    planningMs: null,
    executionMs: null,
    raw: { format: 'text', text: 'plan' },
    highlights: [],
    truncated: false,
    ...overrides,
  };
}

/** A chain `depth` nodes deep, built without recursion. */
export function chain(depth: number): ExplainNode {
  let current = node(`n${depth}`);
  for (let i = depth - 1; i >= 1; i--) current = node(`n${i}`, {}, [current]);
  return current;
}

/** Every node, in pre-order. */
export function nodes(root: ExplainNode): ExplainNode[] {
  const found: ExplainNode[] = [];
  const stack = [root];
  for (let next = stack.pop(); next; next = stack.pop()) {
    found.push(next);
    stack.push(...[...next.children].reverse());
  }
  return found;
}

/** How many levels deep `root` goes (the root is 1). */
export function depthOf(root: ExplainNode): number {
  let deepest = 0;
  const stack: [ExplainNode, number][] = [[root, 1]];
  for (let next = stack.pop(); next; next = stack.pop()) {
    deepest = Math.max(deepest, next[1]);
    for (const child of next[0].children) stack.push([child, next[1] + 1]);
  }
  return deepest;
}
