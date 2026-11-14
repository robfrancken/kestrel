import type { ExplainNode, ObjectRef } from '@suite/contracts';

// What the explain fixtures (WP 5.9 plan §3.2) share: one node with an engine's numbers, and the raw text of a tree.

/** The numbers of one node, as an engine reports them: rows per loop, time inclusive over all loops. */
export interface NodeNumbers {
  estimatedRows: number;
  actualRows: number;
  loops: number;
  totalCost: number;
  actualTimeMs: number;
  spilled?: boolean;
}

export interface NodeShape {
  id: string;
  type: string;
  relation?: ObjectRef;
  detail?: string;
  fullScan?: boolean;
  extra?: ExplainNode['extra'];
}

/** A node; without ANALYZE only the estimates and costs are known, as the engines report them. */
export function planNode(
  shape: NodeShape,
  numbers: NodeNumbers,
  analyzed: boolean,
  children: ExplainNode[] = [],
): ExplainNode {
  return {
    id: shape.id,
    type: shape.type,
    relation: shape.relation ?? null,
    detail: shape.detail ?? null,
    estimatedRows: numbers.estimatedRows,
    actualRows: analyzed ? numbers.actualRows : null,
    loops: analyzed ? numbers.loops : null,
    startupCost: 0,
    totalCost: numbers.totalCost,
    actualTimeMs: analyzed ? numbers.actualTimeMs : null,
    buffers: analyzed
      ? { hit: Math.ceil(numbers.actualRows / 40), read: 3, written: numbers.spilled ? 512 : 0 }
      : null,
    spilled: analyzed ? (numbers.spilled ?? false) : null,
    fullScan: shape.fullScan ?? false,
    extra: shape.extra ?? {},
    children,
  };
}

/** The tree as indented text, one line per node, as `raw` holds it. */
export function rawText(root: ExplainNode): string {
  const lines: string[] = [];
  const stack: [ExplainNode, number][] = [[root, 0]];
  for (let next = stack.pop(); next; next = stack.pop()) {
    const [node, depth] = next;
    const on = node.relation ? ` on ${node.relation.name}` : '';
    lines.push(
      `${'  '.repeat(depth)}${depth === 0 ? '' : '-> '}${node.type}${on}  (rows=${node.estimatedRows})`,
    );
    for (const child of [...node.children].reverse()) stack.push([child, depth + 1]);
  }
  return lines.join('\n');
}
