import { graphlib, layout, type EdgeLabel, type GraphLabel, type NodeLabel } from '@dagrejs/dagre';

import { packRows } from './pack';

// The automatic layout (WP 5.8 plan §2.4), run in the worker: each connected component through dagre, left to right
// with a referenced table left of the tables that reference it; the components packed into rows, largest first; tables
// without keys in a grid after them. It takes and gives numbers only (node indexes and sizes), never names. Dagre's
// ordering phase grows faster than linearly with the largest component, which is why the diagram caps the tables it
// lays out (DIAGRAM_MAX_TABLES) and lays each component out on its own.

export interface LayoutInput {
  /** Node `id`s are their indexes in this list. */
  nodes: { id: number; width: number; height: number }[];
  /** Referenced → referencing. */
  edges: { from: number; to: number }[];
}

export interface LayoutResult {
  /** Each node's top-left corner, by index. */
  positions: { x: number; y: number }[];
  width: number;
  height: number;
}

const NODE_GAP = 32;
const RANK_GAP = 72;
const COMPONENT_GAP = 64;
const MIN_ROW_WIDTH = 2400;
/** The width-to-height ratio the packing aims for. */
const ASPECT = 1.6;

/** The connected components with two or more nodes, and the nodes without an edge, each in index order. */
function components(input: LayoutInput): { groups: number[][]; loose: number[] } {
  const parent = input.nodes.map((_, i) => i);
  const find = (i: number): number => {
    let root = i;
    while (parent[root] !== root) root = parent[root] ?? root;
    return root;
  };
  const linked = new Set<number>();
  for (const { from, to } of edgesOf(input)) {
    linked.add(from).add(to);
    parent[find(from)] = find(to);
  }
  const groups = new Map<number, number[]>();
  const loose: number[] = [];
  input.nodes.forEach((_, i) => {
    if (!linked.has(i)) return void loose.push(i);
    const root = find(i);
    groups.set(root, [...(groups.get(root) ?? []), i]);
  });
  return { groups: [...groups.values()], loose };
}

/** The edges between two different, known nodes, each pair once. */
function edgesOf(input: LayoutInput): { from: number; to: number }[] {
  const seen = new Set<string>();
  return input.edges.filter(({ from, to }) => {
    const pair = `${from}:${to}`;
    const known = from !== to && input.nodes[from] !== undefined && input.nodes[to] !== undefined;
    if (!known || seen.has(pair)) return false;
    seen.add(pair);
    return true;
  });
}

/** One component through dagre, moved so its bounding box starts at 0, 0. */
function layoutComponent(input: LayoutInput, members: number[], edges: { from: number; to: number }[]) {
  const graph = new graphlib.Graph<GraphLabel, NodeLabel, EdgeLabel>();
  graph.setGraph({ rankdir: 'LR', nodesep: NODE_GAP, ranksep: RANK_GAP, marginx: 0, marginy: 0 });
  graph.setDefaultEdgeLabel(() => ({}));
  const inside = new Set(members);
  for (const i of members) {
    const node = input.nodes[i];
    if (node) graph.setNode(String(i), { width: node.width, height: node.height });
  }
  for (const { from, to } of edges) if (inside.has(from)) graph.setEdge(String(from), String(to));
  layout(graph);
  const corners = members.map((i) => {
    const { x = 0, y = 0, width, height } = graph.node(String(i));
    return { i, x: x - width / 2, y: y - height / 2, right: x + width / 2, bottom: y + height / 2 };
  });
  const left = Math.min(...corners.map((c) => c.x));
  const top = Math.min(...corners.map((c) => c.y));
  return {
    members: corners.map((c) => ({ i: c.i, x: c.x - left, y: c.y - top })),
    width: Math.max(...corners.map((c) => c.right)) - left,
    height: Math.max(...corners.map((c) => c.bottom)) - top,
  };
}

export function layoutDiagram(input: LayoutInput): LayoutResult {
  const positions = input.nodes.map(() => ({ x: 0, y: 0 }));
  if (input.nodes.length === 0) return { positions, width: 0, height: 0 };
  const edges = edgesOf(input);
  const { groups, loose } = components(input);
  const laid = groups
    .map((members) => layoutComponent(input, members, edges))
    // Largest first; ties by their first node, so the order never depends on the engine's sort.
    .sort(
      (a, b) => b.width * b.height - a.width * a.height || (a.members[0]?.i ?? 0) - (b.members[0]?.i ?? 0),
    );
  // Rows as wide as a 1.6:1 whole would be, gaps counted, so the diagram fits a window's shape rather than a column.
  const area =
    laid.reduce((sum, c) => sum + (c.width + COMPONENT_GAP) * (c.height + COMPONENT_GAP), 0) +
    loose.reduce(
      (sum, i) =>
        sum + ((input.nodes[i]?.width ?? 0) + NODE_GAP) * ((input.nodes[i]?.height ?? 0) + NODE_GAP),
      0,
    );
  const rowWidth = Math.max(MIN_ROW_WIDTH, Math.sqrt(area * ASPECT));

  const placed = packRows(laid, rowWidth, COMPONENT_GAP);
  laid.forEach((component, c) => {
    const at = placed.positions[c] ?? { x: 0, y: 0 };
    for (const m of component.members) positions[m.i] = { x: at.x + m.x, y: at.y + m.y };
  });
  const top = placed.height === 0 ? 0 : placed.height + COMPONENT_GAP;
  const grid = packRows(
    loose.map((i) => input.nodes[i] ?? { width: 0, height: 0 }),
    rowWidth,
    NODE_GAP,
  );
  loose.forEach((i, n) => {
    const at = grid.positions[n] ?? { x: 0, y: 0 };
    positions[i] = { x: at.x, y: top + at.y };
  });
  return {
    positions,
    width: Math.max(placed.width, grid.width),
    height: grid.height === 0 ? placed.height : top + grid.height,
  };
}
