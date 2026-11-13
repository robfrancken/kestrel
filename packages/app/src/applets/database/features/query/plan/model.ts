import type { ExplainHighlight, ExplainNode, ExplainPlan, ObjectRef } from '@suite/contracts';

// The plan view's model (WP 5.9 plan Tasks F1b and F2): the tree's rows, each step's self time and its share of the
// whole. The numbers follow the contract's conventions: `actualTimeMs` is inclusive, over all loops; costs are the
// engine's own, and a step's total cost includes its children's.

export type WidthBy = 'time' | 'cost';
export type PlanLayout = 'tree' | 'flame';
/** The plan as a diagram, the engine's own text, or statistics per step type or per table. */
export type PlanView = 'diagram' | 'raw' | 'byType' | 'byTable';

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
export const selfTimeMs = (node: ExplainNode): number | null =>
  node.actualTimeMs === null ? null : selfAmount(node, 'time');

/** What the bars measure: time needs ANALYZE, so a plan without it uses cost. */
export const measureOf = (plan: ExplainPlan, by: WidthBy): WidthBy => (plan.analyzed ? by : 'cost');

/** The step's inclusive time or its total cost; 0 when the engine gave none. */
export const amountOf = (node: ExplainNode, by: WidthBy): number =>
  (by === 'time' ? node.actualTimeMs : node.totalCost) ?? 0;

/** The step's own part of what `by` measures: its amount less its children's, never below 0. */
export function selfAmount(node: ExplainNode, by: WidthBy): number {
  const children = node.children.reduce((sum, child) => sum + amountOf(child, by), 0);
  return Math.max(0, amountOf(node, by) - children);
}

/** The step's share of the whole plan, from 0 to 1, by its inclusive time or its total cost. */
export function share(node: ExplainNode, by: WidthBy, plan: ExplainPlan): number {
  const measure = measureOf(plan, by);
  const whole = amountOf(plan.root, measure);
  return whole > 0 ? Math.min(1, Math.max(0, amountOf(node, measure) / whole)) : 0;
}

/** The step whose own part of what `by` measures is largest, with that part's share of the whole; null without
 *  numbers. The plan's notice says where the time goes from it, and the tree draws its bar in amber (UI-15). */
export function costliest(plan: ExplainPlan, by: WidthBy): { node: ExplainNode; share: number } | null {
  const measure = measureOf(plan, by);
  const whole = amountOf(plan.root, measure);
  if (whole <= 0) return null;
  let best: ExplainNode | null = null;
  let most = 0;
  for (const node of allNodes(plan.root)) {
    const own = selfAmount(node, measure);
    if (own > most) [best, most] = [node, own];
  }
  return best ? { node: best, share: Math.min(1, most / whole) } : null;
}

/** A table as the plan shows it: its schema and name. */
export const relationName = (ref: ObjectRef | null): string =>
  ref ? [ref.schema, ref.name].filter((part) => part !== null).join('.') : '';

/** The plan as the JSON the user copies or exports: all of it, the engine's raw text included. */
export const planJson = (plan: ExplainPlan): string => JSON.stringify(plan, null, 2);

/** The plan's highlights by the step they point at. */
export function highlightsByNode(plan: ExplainPlan): Map<string, ExplainHighlight[]> {
  const byNode = new Map<string, ExplainHighlight[]>();
  for (const highlight of plan.highlights)
    byNode.set(highlight.nodeId, [...(byNode.get(highlight.nodeId) ?? []), highlight]);
  return byNode;
}

/** Every step under `root`, the root included, in no particular order. */
export function allNodes(root: ExplainNode): ExplainNode[] {
  const all: ExplainNode[] = [];
  // A stack, not recursion: a plan is at most EXPLAIN_MAX_NODES nodes.
  const stack = [root];
  for (let next = stack.pop(); next; next = stack.pop()) {
    all.push(next);
    stack.push(...next.children);
  }
  return all;
}

/** How many steps the plan has. */
export const nodeCount = (root: ExplainNode): number => allNodes(root).length;

/** The step with this id, if the plan has one. */
export const findNode = (root: ExplainNode, id: string | null): ExplainNode | null =>
  id === null ? null : (allNodes(root).find((node) => node.id === id) ?? null);

const fine = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const seconds = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** A plan's times keep their fractions: "0.42 ms", "61.5 ms", "3.4 s". */
export const formatMs = (ms: number): string =>
  ms < 1000 ? `${fine.format(ms)} ms` : `${seconds.format(ms / 1000)} s`;

/** A cost, in the engine's own units. */
export const formatCost = (cost: number): string => fine.format(cost);
