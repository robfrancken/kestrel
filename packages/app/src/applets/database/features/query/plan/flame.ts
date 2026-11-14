import type { ExplainNode } from '@suite/contracts';

import { amountOf, relationName, type WidthBy } from './model';

// The flame layout (WP 5.9 plan Task F2a): an icicle chart, the root across the top and each step under its parent.
// Children split their parent's width by their time or cost, left to right; what's left is the parent's own part.
// Children narrower than a pixel merge into one "+N" rect, and the steps under them aren't drawn. Shared by the flame
// graph on screen (PlanFlame.vue) and the exported image (image.ts).

/** A row of the graph, in px. */
export const FLAME_ROW = 22;
/** The narrowest rect drawn on its own; a merged rect is at least this wide. */
export const FLAME_MIN_PX = 1;

export interface FlameRect {
  /** The step's id, or the parent's id and `+` for a merged rect. */
  id: string;
  /** The step, or null for a merged rect. */
  node: ExplainNode | null;
  /** How many steps a merged rect stands for; 0 for a step. */
  merged: number;
  x: number;
  y: number;
  w: number;
  depth: number;
}

type Pending = { node: ExplainNode; x: number; w: number; depth: number } | { merged: FlameRect };

/** The rects of the plan under `root`, in tree order (a merged rect after its siblings), for a graph `width` wide. */
export function flameRects(root: ExplainNode, by: WidthBy, width: number): FlameRect[] {
  const rects: FlameRect[] = [];
  // A stack, not recursion: a plan is at most EXPLAIN_MAX_NODES nodes.
  const stack: Pending[] = [{ node: root, x: 0, w: width, depth: 0 }];
  for (let next = stack.pop(); next; next = stack.pop()) {
    if ('merged' in next) {
      rects.push(next.merged);
      continue;
    }
    const { node, x, w, depth } = next;
    rects.push({ id: node.id, node, merged: 0, x, y: depth * FLAME_ROW, w, depth });
    if (node.children.length === 0) continue;
    const amounts = node.children.map((child) => amountOf(child, by));
    const sum = amounts.reduce((total, amount) => total + amount, 0);
    // Children never outgrow their parent; with no numbers at all, they share it evenly.
    const whole = Math.max(amountOf(node, by), sum);
    const placed: Pending[] = [];
    let cx = x;
    let tiny = 0;
    let tinyWidth = 0;
    node.children.forEach((child, i) => {
      const cw = whole > 0 ? (w * (amounts[i] ?? 0)) / whole : w / node.children.length;
      if (cw < FLAME_MIN_PX) {
        tiny++;
        tinyWidth += cw;
        return;
      }
      placed.push({ node: child, x: cx, w: cw, depth: depth + 1 });
      cx += cw;
    });
    if (tiny > 0)
      stack.push({
        merged: {
          id: `${node.id}+`,
          node: null,
          merged: tiny,
          x: cx,
          y: (depth + 1) * FLAME_ROW,
          w: Math.max(tinyWidth, FLAME_MIN_PX),
          depth: depth + 1,
        },
      });
    for (let i = placed.length - 1; i >= 0; i--) {
      const child = placed[i];
      if (child) stack.push(child);
    }
  }
  return rects;
}

/** The graph's height for these rects. */
export const flameHeight = (rects: readonly FlameRect[]): number =>
  (rects.reduce((deepest, rect) => Math.max(deepest, rect.depth), 0) + 1) * FLAME_ROW;

/** A step's label: its type and, when it reads one, the table. */
export function stepLabel(node: ExplainNode): string {
  const table = relationName(node.relation);
  return table ? `${node.type} ${table}` : node.type;
}

/** About how many characters of 11 px text fit in a rect `w` wide, after its padding. */
const AVERAGE_CHAR_PX = 6.5;
const TEXT_PADDING_PX = 8;

/** The label as it fits in a rect `w` wide: clipped with an ellipsis, or empty when not even that fits. */
export function clipLabel(label: string, w: number): string {
  const fits = Math.floor((w - TEXT_PADDING_PX) / AVERAGE_CHAR_PX);
  if (fits < 2) return '';
  return label.length <= fits ? label : `${label.slice(0, fits - 1)}…`;
}
