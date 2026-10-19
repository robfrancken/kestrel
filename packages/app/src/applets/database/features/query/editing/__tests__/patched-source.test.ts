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

  // The stored result never changes: a shown row's values are at its base row, unless a commit updated or inserted it
  // (then no stored row holds them). Row detail and Copy read the stored result through this mapping.
  it('maps shown rows to the base rows that hold their values: none for rows a commit updated or inserted', () => {
    const source = createPatchedSource(arraySource(rows()));
    expect([0, 1, 2, 3].map((i) => source.storedRow(i))).toEqual([0, 1, 2, 3]);
    source.apply({ updated: [{ row: 2, values: [3, 'C'] }], deleted: [0], inserted: [[5, 'e']] });
    // Now: b, C, d, e.
    expect([0, 1, 2, 3].map((i) => source.storedRow(i))).toEqual([1, null, 3, null]);
    // Delete C (1); update the inserted e (3).
    source.apply({ updated: [{ row: 3, values: [5, 'E'] }], deleted: [1], inserted: [] });
    // Now: b, d, E.
    expect([0, 1, 2].map((i) => source.storedRow(i))).toEqual([1, 3, null]);
    expect(source.storedRow(3)).toBeNull();
    expect(source.storedRow(-1)).toBeNull();
  });

  it('maps a deleted row’s neighbours past it: one deleted row, several, and after an insert', () => {
    const five = (): CellValue[][] => [...rows(), [5, 'e']];
    const one = createPatchedSource(arraySource(five()));
    one.apply({ updated: [], deleted: [2], inserted: [] });
    expect([0, 1, 2, 3].map((i) => one.storedRow(i))).toEqual([0, 1, 3, 4]);

    const several = createPatchedSource(arraySource(five()));
    several.apply({ updated: [], deleted: [0, 2, 3], inserted: [] });
    expect([0, 1].map((i) => several.storedRow(i))).toEqual([1, 4]);

    // An insert, then a delete in a second commit: the inserted row stays without a stored row.
    const later = createPatchedSource(arraySource(five()));
    later.apply({ updated: [], deleted: [], inserted: [[6, 'f']] });
    later.apply({ updated: [], deleted: [2], inserted: [] });
    expect([0, 1, 2, 3, 4].map((i) => later.storedRow(i))).toEqual([0, 1, 3, 4, null]);
  });

  it('maps shown row ranges to base row ranges, split where deleted rows leave gaps', () => {
    const source = createPatchedSource(arraySource([...rows(), [5, 'e'], [6, 'f']]));
    const range = (rowStart: number, rowEnd: number) => ({ rowStart, rowEnd, colStart: 0, colEnd: 2 });
    expect(source.storedRanges([range(1, 3)])).toEqual([range(1, 3)]);
    source.apply({ updated: [], deleted: [2, 4], inserted: [] });
    // Now: a, b, d, f (base 0, 1, 3, 5).
    expect(source.storedRanges([range(0, 4)])).toEqual([range(0, 2), range(3, 4), range(5, 6)]);
    expect(source.storedRanges([range(2, 3), { ...range(0, 1), colStart: 1 }])).toEqual([
      range(3, 4),
      { ...range(0, 1), colStart: 1 },
    ]);
    expect(source.storedRanges([range(1, 1)])).toEqual([]);
  });

  it('maps no range that holds a row a commit updated or inserted', () => {
    const source = createPatchedSource(arraySource(rows()));
    source.apply({ updated: [{ row: 1, values: [2, 'B'] }], deleted: [], inserted: [[5, 'e']] });
    const range = (rowStart: number, rowEnd: number) => ({ rowStart, rowEnd, colStart: 0, colEnd: 2 });
    expect(source.storedRanges([range(0, 1), range(2, 4)])).toEqual([range(0, 1), range(2, 4)]);
    expect(source.storedRanges([range(0, 2)])).toBeNull();
    expect(source.storedRanges([range(3, 5)])).toBeNull();
    // An updated row deleted later no longer counts.
    source.apply({ updated: [], deleted: [1], inserted: [] });
    expect(source.storedRanges([range(0, 3)])).toEqual([range(0, 1), range(2, 4)]);
  });
});
