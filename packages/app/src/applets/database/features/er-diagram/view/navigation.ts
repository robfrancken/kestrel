import type { DiagramEdge, DiagramModel } from '../model/model';
import type { Rect } from './viewport';

// Moving between tables from the keyboard (WP 5.8 plan §2.7). An arrow goes to the nearest table whose centre lies
// inside a 90° cone that way; distance across the arrow counts double, so a table straight ahead wins over one nearer
// but off to the side. Alt+→ and Alt+← go through the focused table's relations: its keys out, then the keys into it.

export type Direction = 'up' | 'down' | 'left' | 'right';

const centre = (r: Rect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

export function nearest(boxes: ReadonlyMap<string, Rect>, from: string, direction: Direction): string | null {
  const origin = boxes.get(from);
  if (!origin) return null;
  const o = centre(origin);
  let best: { key: string; score: number } | null = null;
  for (const [key, box] of boxes) {
    if (key === from) continue;
    const c = centre(box);
    const dx = c.x - o.x;
    const dy = c.y - o.y;
    const along = direction === 'right' ? dx : direction === 'left' ? -dx : direction === 'down' ? dy : -dy;
    const across = Math.abs(direction === 'left' || direction === 'right' ? dy : dx);
    if (along <= 0 || across > along) continue;
    const score = along * along + 4 * across * across;
    if (!best || score < best.score) best = { key, score };
  }
  return best?.key ?? null;
}

export interface Relation {
  direction: 'out' | 'in';
  /** The table at the other end. */
  other: string;
  edge: DiagramEdge;
}

/** A table's keys out (a self-reference among them), then the keys into it, each in edge order. */
export function relations(model: DiagramModel, key: string): Relation[] {
  const out = model.edges
    .filter((e) => e.from.key === key)
    .map((edge) => ({ direction: 'out' as const, other: edge.to.key, edge }));
  const into = model.edges
    .filter((e) => e.to.key === key && e.from.key !== key)
    .map((edge) => ({ direction: 'in' as const, other: edge.from.key, edge }));
  return [...out, ...into];
}
