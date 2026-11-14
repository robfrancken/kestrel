import { describe, expect, it } from 'vitest';

import { anchorRow, edgeGeometry, endMarks } from '../view/edges';
import { NODE_HEADER, NODE_ROW } from '../model/sizes';
import { buildModel } from '../model/model';
import { POSTGRES_SCOPE, postgresShop } from './fixtures';

// Edges between columns (WP 5.8 plan §2.5): from the referencing column's row to the referenced column's row, on the
// sides of the two nodes that face each other, with crow's-foot ends drawn as path segments.

const box = (x: number, y = 0) => ({ x, y, width: 200, height: 120 });

describe('edgeGeometry', () => {
  it('leaves the right of a node on the left and enters the left of a node on the right, at the rows', () => {
    const g = edgeGeometry(box(0), 1, box(400), 0, false);
    expect(g.start).toEqual({ x: 200, y: NODE_HEADER + NODE_ROW * 1.5 });
    expect(g.end).toEqual({ x: 400, y: NODE_HEADER + NODE_ROW / 2 });
    expect(g.startSide).toBe('right');
    expect(g.endSide).toBe('left');
    expect(g.d).toMatch(/^M200 58C/);
  });

  it('turns round when the referenced node is on the left', () => {
    const g = edgeGeometry(box(400), 0, box(0), 0, false);
    expect(g.startSide).toBe('left');
    expect(g.endSide).toBe('right');
  });

  it('anchors on the header when the row isn’t drawn', () => {
    expect(edgeGeometry(box(0), null, box(400), null, false).start.y).toBe(NODE_HEADER / 2);
  });

  it('loops a self-reference on the right of its node', () => {
    const g = edgeGeometry(box(0), 2, box(0), 0, true);
    expect(g.startSide).toBe('right');
    expect(g.endSide).toBe('right');
    expect(g.start.x).toBe(200);
    expect(g.end.x).toBe(200);
  });
});

describe('endMarks', () => {
  it('draws a crow’s foot for many, a bar for one, and a circle for optional', () => {
    const many = endMarks({ x: 0, y: 0 }, 'left', { many: true, optional: false });
    const one = endMarks({ x: 0, y: 0 }, 'left', { many: false, optional: false });
    const optional = endMarks({ x: 0, y: 0 }, 'left', { many: true, optional: true });
    expect(many.lines.split('M')).toHaveLength(4); // three strokes of the foot
    expect(one.lines.split('M')).toHaveLength(2);
    expect(many.circle).toBeNull();
    expect(optional.circle).not.toBeNull();
  });
});

describe('anchorRow', () => {
  const model = buildModel(postgresShop, POSTGRES_SCOPE, true);
  const table = (name: string) => model.tables.find((t) => t.ref.name === name && !t.stub);

  it('is the row of the key’s first column, in full or in compact mode', () => {
    const orders = table('orders');
    expect(orders && anchorRow(orders, 'coupon_id', false)).toBe(2);
    expect(orders && anchorRow(orders, 'coupon_id', true)).toBe(2);
    const customers = table('customers');
    expect(customers && anchorRow(customers, 'email', true)).toBe(1);
  });

  it('is null for a column that isn’t drawn, and for a stub', () => {
    const notes = table('notes');
    expect(notes && anchorRow(notes, 'body', true)).toBeNull();
    const stub = model.tables.find((t) => t.stub);
    expect(stub && anchorRow(stub, 'id', false)).toBeNull();
  });
});
