import { describe, expect, it, vi } from 'vitest';
import { shallowRef } from 'vue';

import { fetchRows, MAX_SELECTED_ROWS, selectedRows } from '../selection';

// The rows a grid selection touches (database 1.x §4.1): shared by the table browser and editable query results for
// duplicate, delete and bulk edit.

const range = (rowStart: number, rowEnd: number) => ({ rowStart, rowEnd, colStart: 0, colEnd: 2 });

describe('selectedRows', () => {
  it('lists the rows of overlapping ranges once, sorted', () => {
    expect(selectedRows([range(5, 8), range(2, 6)], { row: 7 })).toEqual({
      rows: [2, 3, 4, 5, 6, 7],
      total: 6,
    });
  });

  it('lists the rows of a gutter selection (whole rows)', () => {
    const gutter = { rowStart: 3, rowEnd: 5, colStart: 0, colEnd: 40 };
    expect(selectedRows([gutter], { row: 3 })).toEqual({ rows: [3, 4], total: 2 });
  });

  it('is the active row when no range is selected', () => {
    expect(selectedRows([], { row: 9 })).toEqual({ rows: [9], total: 1 });
    expect(selectedRows([], null)).toEqual({ rows: [], total: 0 });
  });

  it('lists at most the limit and counts the rest', () => {
    const { rows, total } = selectedRows([range(0, 12_000)], { row: 0 });
    expect(MAX_SELECTED_ROWS).toBe(10_000);
    expect(rows).toHaveLength(10_000);
    expect(rows[9_999]).toBe(9_999);
    expect(total).toBe(12_000);
    expect(selectedRows([range(0, 10), range(20, 30)], null, 15)).toEqual({
      rows: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 20, 21, 22, 23, 24],
      total: 20,
    });
  });
});

describe('fetchRows', () => {
  it('fetches the span of the source rows once and skips inserted rows', async () => {
    const ensureRange = vi.fn(() => Promise.resolve());
    const source = { rowCount: shallowRef(100), ensureRange };
    await fetchRows(source, [40, 12, 99, 100, 101]);
    expect(ensureRange).toHaveBeenCalledTimes(1);
    expect(ensureRange).toHaveBeenCalledWith(12, 100);
  });

  it('fetches nothing for inserted rows only', async () => {
    const ensureRange = vi.fn(() => Promise.resolve());
    await fetchRows({ rowCount: shallowRef(3), ensureRange }, [3, 4]);
    await fetchRows({ rowCount: shallowRef(3), ensureRange }, []);
    expect(ensureRange).not.toHaveBeenCalled();
  });
});
