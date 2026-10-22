import type { ExplainNode } from '@suite/contracts';

// Walking a plan's tree (WP 5.9 plan, Task E1). A driver's tree can be arbitrarily deep, so both walks use a stack,
// never recursion.

/** Calls `visit` for every node in pre-order, with its parent (null for the root). */
export function walk(
  root: ExplainNode,
  visit: (node: ExplainNode, parent: ExplainNode | null) => void,
): void {
  const stack: [ExplainNode, ExplainNode | null][] = [[root, null]];
  for (let next = stack.pop(); next; next = stack.pop()) {
    const [node, parent] = next;
    visit(node, parent);
    for (let i = node.children.length - 1; i >= 0; i--) stack.push([node.children[i]!, node]);
  }
}

export interface CopyLimits {
  maxNodes: number;
  /** The root is level 1. */
  maxDepth: number;
  /** Told each copy, in pre-order: false leaves it and every later node out, as `maxNodes` does. The root stays. */
  keep?: (copy: ExplainNode) => boolean;
}

/**
 * A copy of the tree under `root`, built in pre-order: each node through `map`, keeping at most `maxNodes` nodes and
 * `maxDepth` levels. `cut` says whether any node was left out.
 */
export function copyTree(
  root: ExplainNode,
  map: (node: ExplainNode) => ExplainNode = (node) => node,
  limits: CopyLimits = { maxNodes: Infinity, maxDepth: Infinity },
): { root: ExplainNode; cut: boolean } {
  let cut = false;
  let kept = 0;
  let copied: ExplainNode | null = null;
  const stack: { from: ExplainNode; into: ExplainNode | null; depth: number }[] = [
    { from: root, into: null, depth: 1 },
  ];
  for (let next = stack.pop(); next; next = stack.pop()) {
    // The rest of the stack comes later in pre-order, so stopping here keeps the first `maxNodes`.
    if (kept === limits.maxNodes) {
      cut = true;
      break;
    }
    kept++;
    const { from, into, depth } = next;
    const copy: ExplainNode = { ...map(from), children: [] };
    if (!(limits.keep?.(copy) ?? true) && into) {
      cut = true;
      break;
    }
    if (into) into.children.push(copy);
    else copied = copy;
    if (from.children.length === 0) continue;
    if (depth >= limits.maxDepth) {
      cut = true;
      continue;
    }
    for (let i = from.children.length - 1; i >= 0; i--)
      stack.push({ from: from.children[i]!, into: copy, depth: depth + 1 });
  }
  return { root: copied ?? { ...map(root), children: [] }, cut };
}
