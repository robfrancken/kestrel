import type { DiagramTable } from '../model/model';
import { drawnColumns, NODE_HEADER, NODE_ROW } from '../model/sizes';
import type { Rect } from './viewport';

// Edges between columns (WP 5.8 plan §2.5): a cubic curve from the referencing column's row to the referenced column's
// row, leaving and entering on the sides of the two nodes that face each other; a self-reference loops on the right.
// The ends are path segments, not <marker>s, so an export draws them the same: a crow's foot for many, a bar for
// one, and a circle when the key is optional.

export type Side = 'left' | 'right';

export interface EdgeGeometry {
  d: string;
  start: { x: number; y: number };
  end: { x: number; y: number };
  startSide: Side;
  endSide: Side;
}

const round = (n: number): number => Math.round(n * 10) / 10;

/** The row a column is drawn in, or null when it isn't drawn (then the edge meets the header). */
export function anchorRow(table: DiagramTable, column: string | undefined, compact: boolean): number | null {
  if (table.stub || column === undefined) return null;
  const at = drawnColumns(table, compact).columns.findIndex((c) => c.name === column);
  return at < 0 ? null : at;
}

const rowY = (box: Rect, row: number | null): number =>
  box.y + (row === null ? NODE_HEADER / 2 : NODE_HEADER + NODE_ROW * row + NODE_ROW / 2);

export function edgeGeometry(
  from: Rect,
  fromRow: number | null,
  to: Rect,
  toRow: number | null,
  self: boolean,
): EdgeGeometry {
  const forwards = self || to.x + to.width / 2 >= from.x + from.width / 2;
  const startSide: Side = self || forwards ? 'right' : 'left';
  const endSide: Side = self ? 'right' : forwards ? 'left' : 'right';
  const start = { x: startSide === 'right' ? from.x + from.width : from.x, y: rowY(from, fromRow) };
  const end = { x: endSide === 'right' ? to.x + to.width : to.x, y: rowY(to, toRow) };
  const reach = self ? 48 : Math.max(40, Math.abs(end.x - start.x) / 2);
  const out = (side: Side) => (side === 'right' ? 1 : -1);
  const c1 = { x: start.x + out(startSide) * reach, y: start.y };
  const c2 = { x: end.x + out(endSide) * reach, y: end.y };
  const p = (q: { x: number; y: number }) => `${round(q.x)} ${round(q.y)}`;
  return { d: `M${p(start)}C${p(c1)} ${p(c2)} ${p(end)}`, start, end, startSide, endSide };
}

/** The marks at one end of an edge, drawn outward from the node's side. */
export function endMarks(
  point: { x: number; y: number },
  side: Side,
  { many, optional }: { many: boolean; optional: boolean },
): { lines: string; circle: { cx: number; cy: number; r: number } | null } {
  const s = side === 'right' ? 1 : -1;
  const { x, y } = point;
  const lines = many
    ? `M${x + s * 12} ${y}L${x} ${y - 6}M${x + s * 12} ${y}L${x} ${y}M${x + s * 12} ${y}L${x} ${y + 6}`
    : `M${x + s * 8} ${y - 6}L${x + s * 8} ${y + 6}`;
  return { lines, circle: optional ? { cx: x + s * 18, cy: y, r: 4 } : null };
}
