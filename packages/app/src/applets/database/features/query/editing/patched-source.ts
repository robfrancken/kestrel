import type { CellValue, RowRange } from '@suite/contracts';
import type { RowSource } from '@suite/grid';
import { computed, shallowRef, type ShallowRef } from 'vue';

// A result's rows as the database has them after commits (WP 3.1 scope item 2). The core's stored result never
// changes, so committed rows are laid over it here: updated rows replaced with what the database returned, deleted
// rows hidden, inserted rows appended. Indexes in `apply` are this source's own, as the grid and the staged-edit
// store see them. Reads of the stored result (row detail's Load and Save, Copy) go through `storedRow` and
// `storedRanges`: below a deleted row, a shown row sits one place up from its stored row.

export interface Patch {
  updated: { row: number; values: CellValue[] }[];
  deleted: number[];
  inserted: CellValue[][];
}

export interface PatchedSource extends RowSource {
  /** True once a commit has been laid over the result. */
  readonly patched: ShallowRef<boolean>;
  /** The base row that holds shown row `index`'s values; null when none does (a commit updated or inserted it). */
  storedRow(index: number): number | null;
  /** Ranges of shown rows as ranges of base rows, split where deleted rows leave gaps; null when one of the rows has
   *  no base row holding its values. */
  storedRanges(ranges: readonly RowRange[]): RowRange[] | null;
  apply(patch: Patch): void;
}

export function createPatchedSource(base: RowSource): PatchedSource {
  /** Base row index → its committed values. */
  const updated = new Map<number, CellValue[]>();
  /** Hidden base rows, ascending. */
  let deleted: number[] = [];
  let appended: CellValue[][] = [];
  const own = shallowRef(0);
  const patched = shallowRef(false);

  const baseVisible = (): number => base.rowCount.value - deleted.length;

  /** The base index of visible row `index` (< baseVisible). */
  const toBase = (index: number): number => {
    let row = index;
    for (const hidden of deleted) {
      if (hidden <= row) row++;
      else break;
    }
    return row;
  };

  return {
    columns: base.columns,
    complete: base.complete,
    rowCount: computed(() => {
      void own.value;
      return baseVisible() + appended.length;
    }),
    version: computed(() => base.version.value + own.value),
    patched,
    getRow(index) {
      if (index < 0) return undefined;
      if (index >= baseVisible()) return appended[index - baseVisible()];
      const row = toBase(index);
      return updated.get(row) ?? base.getRow(row);
    },
    storedRow(index) {
      if (index < 0 || index >= baseVisible()) return null;
      const row = toBase(index);
      return updated.has(row) ? null : row;
    },
    storedRanges(ranges) {
      if (!patched.value) return ranges.map((range) => ({ ...range }));
      const visible = baseVisible();
      const gone = new Set(deleted);
      const out: RowRange[] = [];
      for (const range of ranges) {
        if (range.rowEnd <= range.rowStart) continue;
        // Rows past the base rows are inserted ones.
        if (range.rowEnd > visible) return null;
        const first = toBase(range.rowStart);
        const last = toBase(range.rowEnd - 1);
        for (const row of updated.keys()) if (row >= first && row <= last && !gone.has(row)) return null;
        let start = first;
        for (const row of deleted) {
          if (row <= first || row >= last) continue;
          if (row > start) out.push({ ...range, rowStart: start, rowEnd: row });
          start = row + 1;
        }
        out.push({ ...range, rowStart: start, rowEnd: last + 1 });
      }
      return out;
    },
    ensureRange(start, end) {
      const last = Math.min(end, baseVisible()) - 1;
      if (last < start) return Promise.resolve();
      return base.ensureRange(toBase(start), toBase(last) + 1);
    },
    apply(patch) {
      const visible = baseVisible();
      // Every index is read against the rows as they were before this patch.
      for (const { row, values } of patch.updated) {
        if (row < visible) updated.set(toBase(row), values);
        else if (appended[row - visible]) appended[row - visible] = values;
      }
      const goneBase = patch.deleted.filter((row) => row < visible).map(toBase);
      const goneAppended = new Set(patch.deleted.filter((row) => row >= visible).map((row) => row - visible));
      deleted = [...deleted, ...goneBase].sort((a, b) => a - b);
      appended = [...appended.filter((_, i) => !goneAppended.has(i)), ...patch.inserted];
      patched.value = true;
      own.value++;
    },
  };
}
