import {
  EXPLAIN_MAX_DEPTH,
  EXPLAIN_MAX_NODES,
  EXPLAIN_RAW_MAX_BYTES,
  type ExplainNode,
  type ExplainPlan,
} from '@suite/contracts';

import { cutUtf8 } from '#core/util/utf8';

import { copyTree } from './tree';

// Cutting a driver's plan to the contract's limits (WP 5.9 plan §2.3, Task E1). Drivers return the whole tree, and
// a hostile or huge one must still reach the renderer, cut, as a plan ExplainPlanSchema accepts. The contract bounds
// the nodes, the depth and the raw text; the core also bounds each node's text and all of it together, so the plan
// stays within the 16 MB message limit (review of #182).

export const TYPE_MAX_BYTES = 256;
export const DETAIL_MAX_BYTES = 8 * 1024;
export const EXTRA_MAX_KEYS = 64;
export const EXTRA_KEY_MAX_BYTES = 256;
export const EXTRA_VALUE_MAX_BYTES = 2 * 1024;
/** Every node together, as JSON: with EXPLAIN_RAW_MAX_BYTES and a highlight or four per node, well under 16 MB. */
export const NODES_MAX_BYTES = 6 * 1024 * 1024;

/**
 * `plan` with at most EXPLAIN_MAX_NODES nodes (in pre-order), EXPLAIN_MAX_DEPTH levels and EXPLAIN_RAW_MAX_BYTES of
 * raw text, each node's text cut to the limits above, and the nodes past NODES_MAX_BYTES left out.
 */
export function capPlan(plan: ExplainPlan): ExplainPlan {
  let textCut = false;
  const cut = (text: string, maxBytes: number): string => {
    const kept = cutUtf8(text, maxBytes);
    if (kept !== text) textCut = true;
    return kept;
  };
  const trimmed = (node: ExplainNode): ExplainNode => {
    const extra = Object.entries(node.extra);
    if (extra.length > EXTRA_MAX_KEYS) textCut = true;
    return {
      ...node,
      type: cut(node.type, TYPE_MAX_BYTES),
      detail: node.detail === null ? null : cut(node.detail, DETAIL_MAX_BYTES),
      // Object.fromEntries, so a `__proto__` key stays data.
      extra: Object.fromEntries(
        extra
          .slice(0, EXTRA_MAX_KEYS)
          .map(([key, value]) => [
            cut(key, EXTRA_KEY_MAX_BYTES),
            typeof value === 'string' ? cut(value, EXTRA_VALUE_MAX_BYTES) : value,
          ]),
      ),
    };
  };
  let bytes = 0;
  const { root, cut: nodesCut } = copyTree(plan.root, trimmed, {
    maxNodes: EXPLAIN_MAX_NODES,
    maxDepth: EXPLAIN_MAX_DEPTH,
    keep: (copy) => (bytes += Buffer.byteLength(JSON.stringify(copy), 'utf8')) <= NODES_MAX_BYTES,
  });
  const text = cutUtf8(plan.raw.text, EXPLAIN_RAW_MAX_BYTES);
  return {
    ...plan,
    root,
    raw: { ...plan.raw, text },
    truncated: plan.truncated || nodesCut || textCut || text !== plan.raw.text,
  };
}
