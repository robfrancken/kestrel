import type { CellValue } from '@suite/contracts';
import type { GridColumn, RowSource } from '@suite/grid';
import { describe, expect, it } from 'vitest';
import { shallowRef } from 'vue';

import { createPatchedSource } from '../patched-source';

// After a commit the result shows the rows as the database returned them (WP 3.1 scope item 2): updated rows
// replaced, deleted rows gone, inserted rows appended. The core's stored result never changes.

function arraySource(rows: CellValue[][]): RowSource {
  return {
    columns: shallowRef<GridColumn[]>([
      { key: 'id', name: 'id', typeName: 'int4', kind: 'number', nullable: false },
      { key: 'n', name: 'n', typeName: 'text', kind: 'text', nullable: true },
    ]),
    rowCount: shallowRef(rows.length),
    complete: shallowRef(true),
    version: shallowRef(0),
    getRow: (index) => rows[index],
    ensureRange: () => Promise.resolve(),
  };
}

const rows = (): CellValue[][] => [
  [1, 'a'],
  [2, 'b'],
  [3, 'c'],
  [4, 'd'],
];

describe('createPatchedSource', () => {
  it('passes rows through until something is applied', () => {
    const source = createPatchedSource(arraySource(rows()));
    expect(source.rowCount.value).toBe(4);
    expect(source.getRow(2)).toEqual([3, 'c']);
    expect(source.patched.value).toBe(false);
  });

  it('replaces updated rows, hides deleted ones and appends inserted ones', () => {
    const source = createPatchedSource(arraySource(rows()));
    const version = source.version.value;
    source.apply({ updated: [{ row: 2, values: [3, 'C'] }], deleted: [1], inserted: [[5, 'e']] });
    expect(source.rowCount.value).toBe(4);
    expect([0, 1, 2, 3].map((i) => source.getRow(i))).toEqual([
      [1, 'a'],
      [3, 'C'],
      [4, 'd'],
      [5, 'e'],
    ]);
    expect(source.version.value).toBeGreaterThan(version);
    expect(source.patched.value).toBe(true);
  });

  it('applies a second commit in the indexes of the first one’s rows', () => {
    const source = createPatchedSource(arraySource(rows()));
    source.apply({ updated: [], deleted: [0], inserted: [[5, 'e']] });
    // Now: b, c, d, e. Delete c (1) and the inserted e (3); update d (2).
    source.apply({ updated: [{ row: 2, values: [4, 'D'] }], deleted: [1, 3], inserted: [] });
    expect(source.rowCount.value).toBe(2);
    expect([source.getRow(0), source.getRow(1)]).toEqual([
      [2, 'b'],
      [4, 'D'],
    ]);
  });

  // The stored result still holds the rows from before the commit, so results.cell can't load these rows' values.
  it('marks the rows a commit changed: updated and inserted ones, through later commits', () => {
    const source = createPatchedSource(arraySource(rows()));
    expect([0, 1, 2, 3].map((i) => source.committed(i))).toEqual([false, false, false, false]);
    source.apply({ updated: [{ row: 2, values: [3, 'C'] }], deleted: [0], inserted: [[5, 'e']] });
    // Now: b, C, d, e.
    expect([0, 1, 2, 3].map((i) => source.committed(i))).toEqual([false, true, false, true]);
    // Delete C (1); update the inserted e (3).
    source.apply({ updated: [{ row: 3, values: [5, 'E'] }], deleted: [1], inserted: [] });
    // Now: b, d, E.
    expect([0, 1, 2].map((i) => source.committed(i))).toEqual([false, false, true]);
    expect(source.committed(3)).toBe(false);
    expect(source.committed(-1)).toBe(false);
  });
});
