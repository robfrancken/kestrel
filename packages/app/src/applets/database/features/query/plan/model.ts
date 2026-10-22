import type { ExplainHighlight, ExplainNode, ExplainPlan } from '@suite/contracts';

// The plan view's model (WP 5.9 plan Task F1b): the tree's rows, each step's self time and its share of the whole. The
// numbers follow the contract's conventions: `actualTimeMs` is inclusive, over all loops; costs are the engine's own.

export type WidthBy = 'time' | 'cost';
export type PlanLayout = 'tree' | 'flame';
/** The plan as a diagram, or the engine's own text. */
export type PlanView = 'diagram' | 'raw';

export interface PlanRow {
  node: ExplainNode;
  depth: number;
  hasChildren: boolean;
  parentId: string | null;
}

/** The rows on show, in tree order: every node except those under a collapsed one. */
export function flatten(root: ExplainNode, collapsed: ReadonlySet<string>): PlanRow[] {
  const rows: PlanRow[] = [];
  // A stack, not recursion: a plan is at most EXPLAIN_MAX_NODES nodes.
  const stack: { node: ExplainNode; depth: number; parentId: string | null }[] = [
    { node: root, depth: 0, parentId: null },
  ];
  for (let next = stack.pop(); next; next = stack.pop()) {
    const { node, depth } = next;
    rows.push({ node, depth, hasChildren: node.children.length > 0, parentId: next.parentId });
    if (collapsed.has(node.id)) continue;
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i];
      if (child) stack.push({ node: child, depth: depth + 1, parentId: node.id });
    }
  }
  return rows;
}

/** The step's own time: its total less its children's totals, never below 0. Null without ANALYZE. */
export function selfTimeMs(node: ExplainNode): number | null {
  if (node.actualTimeMs === null) return null;
  const children = node.children.reduce((sum, child) => sum + (child.actualTimeMs ?? 0), 0);
  return Math.max(0, node.actualTimeMs - children);
}

/** What the bars measure: time needs ANALYZE, so a plan without it uses cost. */
export const measureOf = (plan: ExplainPlan, by: WidthBy): WidthBy => (plan.analyzed ? by : 'cost');

const amount = (node: ExplainNode, by: WidthBy): number =>
  (by === 'time' ? node.actualTimeMs : node.totalCost) ?? 0;

/** The step's share of the whole plan, from 0 to 1, by its inclusive time or its total cost. */
export function share(node: ExplainNode, by: WidthBy, plan: ExplainPlan): number {
  const measure = measureOf(plan, by);
  const whole = amount(plan.root, measure);
  return whole > 0 ? Math.min(1, Math.max(0, amount(node, measure) / whole)) : 0;
}

/** The plan as the JSON the user copies or exports: all of it, the engine's raw text included. */
export const planJson = (plan: ExplainPlan): string => JSON.stringify(plan, null, 2);

/** The plan's highlights by the step they point at. */
export function highlightsByNode(plan: ExplainPlan): Map<string, ExplainHighlight[]> {
  const byNode = new Map<string, ExplainHighlight[]>();
  for (const highlight of plan.highlights)
    byNode.set(highlight.nodeId, [...(byNode.get(highlight.nodeId) ?? []), highlight]);
  return byNode;
}

/** How many steps the plan has. */
export function nodeCount(root: ExplainNode): number {
  let count = 0;
  const stack = [root];
  for (let next = stack.pop(); next; next = stack.pop()) {
    count++;
    stack.push(...next.children);
  }
  return count;
}

/** The step with this id, if the plan has one. */
export function findNode(root: ExplainNode, id: string | null): ExplainNode | null {
  if (id === null) return null;
  const stack = [root];
  for (let next = stack.pop(); next; next = stack.pop()) {
    if (next.id === id) return next;
    stack.push(...next.children);
  }
  return null;
}

const fine = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const seconds = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** A plan's times keep their fractions: "0.42 ms", "61.5 ms", "3.4 s". */
export const formatMs = (ms: number): string =>
  ms < 1000 ? `${fine.format(ms)} ms` : `${seconds.format(ms / 1000)} s`;

/** A cost, in the engine's own units. */
export const formatCost = (cost: number): string => fine.format(cost);
