import type { VueWrapper } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import { makeColumns, makeSource, render, scrollTo, useGridHarness } from './helpers';

// Hunt 5, design question 13: a partly visible last column showed its header but not its values, as right-aligned
// numbers sat in its hidden part ("stock" looked empty). The column the viewport's right edge cuts takes that part
// as right padding, so its values show at the visible edge.

useGridHarness();

const cutCells = (wrapper: VueWrapper) =>
  wrapper.findAll('[data-pane="scroll"] [data-testid="grid.cell"][data-cut]');
const padded = (wrapper: VueWrapper): number =>
  parseFloat(
    (wrapper.get('[data-pane="scroll"]').element as HTMLElement).style.getPropertyValue('--grid-cut') || '0',
  );

describe('the column the right edge cuts', () => {
  it('pads its cells by the part past the edge, so its values stay in view', async () => {
    // 150 px each: the 800 px viewport's edge falls inside a column, not on a boundary.
    const columns = makeColumns(10).map((column) => ({ ...column, width: 150 }));
    const { source, load } = makeSource(3, columns);
    load(0, 3);
    const wrapper = await render(source);
    const cells = cutCells(wrapper);
    expect(cells).toHaveLength(3);
    expect(new Set(cells.map((cell) => cell.attributes('data-column'))).size).toBe(1);
    expect(padded(wrapper)).toBeGreaterThan(0);
    expect(padded(wrapper)).toBeLessThan(150);
  });

  it('cuts nothing once the last column is wholly in view', async () => {
    const columns = makeColumns(10);
    const { source, load } = makeSource(3, columns);
    load(0, 3);
    const wrapper = await render(source);
    await scrollTo(wrapper, 0, 10_000);
    expect(cutCells(wrapper)).toHaveLength(0);
    expect(padded(wrapper)).toBe(0);
  });
});
