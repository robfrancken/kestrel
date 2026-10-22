import {
  EXPLAIN_MAX_DEPTH,
  EXPLAIN_MAX_NODES,
  EXPLAIN_RAW_MAX_BYTES,
  type ExplainPlan,
} from '@suite/contracts';

import { cutUtf8 } from '#core/util/utf8';

import { copyTree } from './tree';

// Cutting a driver's plan to the contract's limits (WP 5.9 plan §2.3, Task E1). Drivers return the whole tree, and
// a hostile or huge one must still reach the renderer, cut, as a plan ExplainPlanSchema accepts.

/** `plan` with at most EXPLAIN_MAX_NODES nodes (in pre-order), EXPLAIN_MAX_DEPTH levels and EXPLAIN_RAW_MAX_BYTES of raw text. */
export function capPlan(plan: ExplainPlan): ExplainPlan {
  const { root, cut } = copyTree(plan.root, undefined, {
    maxNodes: EXPLAIN_MAX_NODES,
    maxDepth: EXPLAIN_MAX_DEPTH,
  });
  const text = cutUtf8(plan.raw.text, EXPLAIN_RAW_MAX_BYTES);
  return {
    ...plan,
    root,
    raw: { ...plan.raw, text },
    truncated: plan.truncated || cut || text !== plan.raw.text,
  };
}
