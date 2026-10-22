import { describe, expect, it } from 'vitest';

import { layoutDiagram, type LayoutInput, type LayoutResult } from '../layout/layout';
import { handleLayoutMessage, isLayoutInput, isLayoutReply } from '../layout/messages';
import { packRows } from '../layout/pack';

// The automatic layout (WP 5.8 plan §2.4): dagre, left to right, per connected component; the components packed into
// rows, largest first; tables without keys in a grid after them. It runs in a worker, so it takes and gives numbers.

const node = (id: number, width = 180, height = 88) => ({ id, width, height });

function overlaps(input: LayoutInput, result: LayoutResult): [number, number][] {
  const found: [number, number][] = [];
  input.nodes.forEach((a, i) => {
    for (let j = i + 1; j < input.nodes.length; j++) {
      const b = input.nodes[j];
      const pa = result.positions[i];
      const pb = result.positions[j];
      if (!b || !pa || !pb) continue;
      const apart =
        pa.x + a.width <= pb.x ||
        pb.x + b.width <= pa.x ||
        pa.y + a.height <= pb.y ||
        pb.y + b.height <= pa.y;
      if (!apart) found.push([i, j]);
    }
  });
  return found;
}

/** `clusters` trees of `size` tables each (table 0 of a cluster is referenced by the rest), then `loose` tables. */
function schema(clusters: number, size: number, loose: number): LayoutInput {
  const nodes: LayoutInput['nodes'] = [];
  const edges: LayoutInput['edges'] = [];
  for (let c = 0; c < clusters; c++)
    for (let i = 0; i < size; i++) {
      const id = nodes.length;
      nodes.push(node(id, 180 + ((id * 37) % 200), 48 + ((id * 13) % 8) * 20));
      if (i > 0) edges.push({ from: id - i + Math.floor((i - 1) / 2), to: id });
    }
  for (let i = 0; i < loose; i++) nodes.push(node(nodes.length));
  return { nodes, edges };
}

describe('layoutDiagram', () => {
  it('places every table with no two overlapping, and reports the size of the whole', () => {
    const input = schema(6, 7, 5);
    const result = layoutDiagram(input);
    expect(result.positions).toHaveLength(input.nodes.length);
    expect(overlaps(input, result)).toEqual([]);
    for (const [i, p] of result.positions.entries()) {
      const n = input.nodes[i];
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.x + (n?.width ?? 0)).toBeLessThanOrEqual(result.width);
      expect(p.y + (n?.height ?? 0)).toBeLessThanOrEqual(result.height);
    }
  });

  it('puts a referenced table left of the tables that reference it', () => {
    const input = schema(1, 7, 0);
    const { positions } = layoutDiagram(input);
    for (const { from, to } of input.edges)
      expect(positions[from]?.x ?? 0).toBeLessThan(positions[to]?.x ?? 0);
  });

  it('lays out the largest component first, and tables without keys after every component, in order', () => {
    const input: LayoutInput = {
      nodes: [node(0), node(1), node(2), node(3), node(4), node(5), node(6)],
      // Component {0, 1} and the larger {3, 4, 5}; 2 and 6 have no keys.
      edges: [
        { from: 0, to: 1 },
        { from: 3, to: 4 },
        { from: 3, to: 5 },
      ],
    };
    const { positions } = layoutDiagram(input);
    const at = (i: number) => positions[i] ?? { x: NaN, y: NaN };
    expect(at(3).x).toBeLessThan(at(0).x);
    const componentsBottom = Math.max(...[0, 1, 3, 4, 5].map((i) => at(i).y + 88));
    expect(at(2).y).toBeGreaterThanOrEqual(componentsBottom);
    expect(at(6).y).toBeGreaterThanOrEqual(componentsBottom);
    expect(at(2).x).toBeLessThan(at(6).x);
  });

  it('gives the same layout for the same input', () => {
    const input = schema(5, 9, 4);
    expect(layoutDiagram(input)).toEqual(layoutDiagram(structuredClone(input)));
  });

  it('copes with self-references, repeated pairs, cycles and edges to unknown nodes', () => {
    const input: LayoutInput = {
      nodes: [node(0), node(1), node(2)],
      edges: [
        { from: 0, to: 0 },
        { from: 0, to: 1 },
        { from: 0, to: 1 },
        { from: 1, to: 2 },
        { from: 2, to: 0 },
        { from: 1, to: 9 },
      ],
    };
    const result = layoutDiagram(input);
    expect(result.positions).toHaveLength(3);
    expect(overlaps(input, result)).toEqual([]);
  });

  it('lays out an empty diagram as nothing', () => {
    expect(layoutDiagram({ nodes: [], edges: [] })).toEqual({ positions: [], width: 0, height: 0 });
  });

  it('lays out 300 tables in about 30 clusters without an overlap, wider than it is tall', () => {
    const input = schema(30, 9, 30);
    expect(input.nodes).toHaveLength(300);
    const result = layoutDiagram(input);
    expect(overlaps(input, result)).toEqual([]);
    // Shaped like a window, so Fit shows it all well above the 10 % floor.
    expect(result.width / result.height).toBeGreaterThan(1);
    expect(result.width / result.height).toBeLessThan(3);
  });
});

describe('packRows', () => {
  it('fills rows up to the width, then starts a new row below the tallest box', () => {
    const packed = packRows(
      [
        { width: 100, height: 50 },
        { width: 100, height: 80 },
        { width: 100, height: 20 },
      ],
      250,
      10,
    );
    expect(packed.positions).toEqual([
      { x: 0, y: 0 },
      { x: 110, y: 0 },
      { x: 0, y: 90 },
    ]);
    expect(packed).toMatchObject({ width: 210, height: 110 });
  });

  it('puts a box wider than the row on a row of its own', () => {
    const packed = packRows(
      [
        { width: 500, height: 10 },
        { width: 10, height: 10 },
      ],
      100,
      0,
    );
    expect(packed.positions).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 10 },
    ]);
  });
});

describe('worker messages', () => {
  const input: LayoutInput = { nodes: [node(0), node(1)], edges: [{ from: 0, to: 1 }] };

  it('accepts only a layout request of finite numbers', () => {
    expect(isLayoutInput(input)).toBe(true);
    expect(isLayoutInput({ nodes: [{ id: 0, width: '180', height: 88 }], edges: [] })).toBe(false);
    expect(isLayoutInput({ nodes: [{ id: 0, width: Infinity, height: 88 }], edges: [] })).toBe(false);
    expect(isLayoutInput({ nodes: [node(0)], edges: [{ from: 0 }] })).toBe(false);
    expect(isLayoutInput({ nodes: [{ ...node(0), name: 'orders' }], edges: [] })).toBe(false);
    expect(isLayoutInput(null)).toBe(false);
  });

  it('answers a request with its layout, and anything else with a failure', () => {
    expect(handleLayoutMessage({ type: 'layout', input })).toEqual({
      type: 'done',
      result: layoutDiagram(input),
    });
    expect(handleLayoutMessage({ type: 'layout', input: { nodes: 'x' } })).toEqual({
      type: 'failed',
      message: 'Not a layout request',
    });
    expect(handleLayoutMessage('hello')).toMatchObject({ type: 'failed' });
  });

  it('accepts only a reply that places every node', () => {
    const done = handleLayoutMessage({ type: 'layout', input });
    expect(isLayoutReply(done, 2)).toBe(true);
    expect(isLayoutReply(done, 3)).toBe(false);
    expect(isLayoutReply({ type: 'done', result: { positions: [{ x: 0 }], width: 1, height: 1 } }, 1)).toBe(
      false,
    );
    expect(isLayoutReply({ type: 'failed', message: 'x' }, 2)).toBe(true);
    expect(isLayoutReply({ type: 'ready' }, 2)).toBe(false);
  });
});
