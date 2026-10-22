import { describe, expect, it } from 'vitest';

import { buildModel, type DiagramTable } from '../model/model';
import { drawnColumns, NODE_HEADER, NODE_MAX_COLUMNS, NODE_ROW, nodeSize } from '../model/sizes';
import { POSTGRES_SCOPE, postgresShop, structure } from './fixtures';

// Node sizes from text length (WP 5.8 plan §2.4), so the layout never measures the DOM.

const model = buildModel(postgresShop, POSTGRES_SCOPE, true);
const named = (name: string): DiagramTable => {
  const found = model.tables.find((t) => t.ref.name === name && !t.stub);
  if (!found) throw new Error(name);
  return found;
};
const single = (name: string, columns: Parameters<typeof structure>[1]['columns']): DiagramTable => {
  const [only] = buildModel([structure(name, { columns })], POSTGRES_SCOPE, true).tables;
  if (!only) throw new Error(name);
  return only;
};

describe('nodeSize', () => {
  it('is a header plus a row per column', () => {
    expect(nodeSize(named('orders'), false).height).toBe(NODE_HEADER + 4 * NODE_ROW);
  });

  it('is between 180 and 420 px wide, growing with the longest line', () => {
    expect(nodeSize(single('t', ['id']), false).width).toBe(180);
    const middling = nodeSize(
      single('t', [{ name: 'a_rather_long_column_name', type: 'character varying(64)' }]),
      false,
    );
    expect(middling.width).toBeGreaterThan(180);
    expect(middling.width).toBeLessThan(420);
    expect(nodeSize(single('t', ['x'.repeat(200)]), false).width).toBe(420);
    expect(nodeSize(single('y'.repeat(200), ['id']), false).width).toBe(420);
  });

  it('is a header and one row for a stub', () => {
    const stub = model.tables.find((t) => t.stub);
    expect(stub && nodeSize(stub, false)).toEqual({ width: 180, height: NODE_HEADER + NODE_ROW });
  });

  it('is smaller in compact mode, which keeps key columns only', () => {
    expect(drawnColumns(named('customers'), true).columns.map((c) => c.name)).toEqual(['id', 'email']);
    expect(drawnColumns(named('notes'), true).columns.map((c) => c.name)).toEqual(['id']);
    expect(drawnColumns(named('orders'), true).columns).toHaveLength(4);
    expect(nodeSize(named('notes'), true).height).toBe(NODE_HEADER + NODE_ROW);
  });
});

describe('drawnColumns', () => {
  it('draws at most NODE_MAX_COLUMNS columns, with a row counting the rest', () => {
    const wide = single(
      'wide',
      Array.from({ length: 150 }, (_, i) => `c${i}`),
    );
    const drawn = drawnColumns(wide, false);
    expect(drawn.columns).toHaveLength(NODE_MAX_COLUMNS);
    expect(drawn.hidden).toBe(50);
    expect(nodeSize(wide, false).height).toBe(NODE_HEADER + (NODE_MAX_COLUMNS + 1) * NODE_ROW);
  });

  it('hides nothing in a narrow table', () => {
    expect(drawnColumns(named('orders'), false)).toMatchObject({ hidden: 0 });
  });
});
