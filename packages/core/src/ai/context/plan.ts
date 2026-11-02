import { suiteError, type ExplainNode, type ExplainPlanWithoutRaw, type ObjectRef } from '@suite/contracts';

import { jsonBytes } from '#core/util/utf8';

// The plan part of an AI context (WP 5.16 plan §3.3.2, approval change 5): WP 5.9's normalised plan without `raw`, as
// the request carries it. A plan whose relations name another connection is refused; every relation then loses its
// connection id, so none leaves the core. The plan is cut to fit, the deepest steps first, and says it was cut.

/** The most of a plan one context sends. */
export const PLAN_MAX_BYTES = 32 * 1024;

export type SentRelation = Omit<ObjectRef, 'connectionId'>;
export type SentNode = Omit<ExplainNode, 'relation' | 'children'> & {
  relation: SentRelation | null;
  children: SentNode[];
};
export type SentPlan = Omit<ExplainPlanWithoutRaw, 'root'> & { root: SentNode };

/** INVALID_INPUT `planMismatch` for a plan of another connection; else the plan with no connection id in it. */
export function sendablePlan(plan: ExplainPlanWithoutRaw, connectionId: string | null): SentPlan {
  const strip = (node: ExplainNode): SentNode => {
    const named = node.relation?.connectionId ?? '';
    if (named !== '' && named !== connectionId)
      throw suiteError('INVALID_INPUT', 'The plan names a table of another connection', {
        data: { reason: 'planMismatch' },
      });
    let relation: SentRelation | null = null;
    if (node.relation) {
      const { database, schema, name, kind, signature } = node.relation;
      relation = { database, schema, name, kind, ...(signature === undefined ? {} : { signature }) };
    }
    return { ...node, relation, children: node.children.map(strip) };
  };
  return { ...plan, root: strip(plan.root) };
}

/** The tables the plan's steps read, folded as the schema part matches them. */
export function planTables(plan: SentPlan): Set<string> {
  const names = new Set<string>();
  const walk = (node: SentNode): void => {
    if (node.relation) names.add(node.relation.name.toLowerCase());
    node.children.forEach(walk);
  };
  walk(plan.root);
  return names;
}

/** How many steps the plan has. */
export function planSize(plan: SentPlan): number {
  const count = (node: SentNode): number => node.children.reduce((sum, child) => sum + count(child), 1);
  return count(plan.root);
}

/**
 * The plan cut to `maxBytes` of JSON, the deepest steps first (the last of them first), never the root; the
 * highlights of cut steps go with them. `cut` says whether anything went.
 */
export function cutPlan(plan: SentPlan, maxBytes: number): { plan: SentPlan; cut: boolean } {
  let bytes = jsonBytes(plan);
  if (bytes <= maxBytes) return { plan, cut: false };
  const root = structuredClone(plan.root);
  const removed = new Set<string>();
  for (;;) {
    // The steps at the deepest level, each with its parent: all leaves.
    let deepest: { node: SentNode; parent: SentNode }[] = [];
    let depth = -1;
    const walk = (node: SentNode, at: number): void => {
      for (const child of node.children) {
        if (at + 1 > depth) {
          depth = at + 1;
          deepest = [];
        }
        if (at + 1 === depth) deepest.push({ node: child, parent: node });
        walk(child, at + 1);
      }
    };
    walk(root, 0);
    if (deepest.length === 0) break;
    for (const { node, parent } of deepest.reverse()) {
      if (bytes <= maxBytes) break;
      parent.children.splice(parent.children.indexOf(node), 1);
      removed.add(node.id);
      // The step, and the comma before it when it had a sibling.
      bytes -= jsonBytes(node) + (parent.children.length > 0 ? 1 : 0);
    }
    if (bytes <= maxBytes) break;
  }
  const highlights = plan.highlights.filter((highlight) => !removed.has(highlight.nodeId));
  return { plan: { ...plan, root, highlights }, cut: removed.size > 0 };
}
