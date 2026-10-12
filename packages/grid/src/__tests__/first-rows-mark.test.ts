import { describe, expect, it, vi } from 'vitest';
import { nextTick, ref, type Ref } from 'vue';

import { markFirstRows } from '../first-rows-mark';
import type { RowSource } from '../types';

function source(): RowSource & { rows: unknown[][]; bump(): void } {
  const rows: unknown[][] = [];
  const rowCount = ref(0);
  const version = ref(0);
  return {
    rows,
    columns: ref([]),
    rowCount,
    complete: ref(false),
    version,
    getRow: (index) => rows[index] as never,
    ensureRange: () => Promise.resolve(),
    bump() {
      rowCount.value = rows.length;
      version.value++;
    },
  };
}

describe('markFirstRows', () => {
  it('marks once, on the first frame after the first row is cached', async () => {
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => fn());
    const mark = vi.fn();
    const s = source();
    markFirstRows(s, mark);
    expect(mark).not.toHaveBeenCalled();
    s.rows.push([1]);
    s.bump();
    await nextTick();
    expect(mark).toHaveBeenCalledTimes(1);
    s.rows.push([2]);
    s.bump();
    await nextTick();
    expect(mark).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('waits while the row count is known but no row is cached', async () => {
    const mark = vi.fn();
    const s = source();
    markFirstRows(s, mark);
    (s.rowCount as Ref<number>).value = 10;
    await nextTick();
    expect(mark).not.toHaveBeenCalled();
  });

  it('marks a source whose first row is already cached', () => {
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => fn());
    const mark = vi.fn();
    const s = source();
    s.rows.push([1]);
    s.bump();
    markFirstRows(s, mark);
    expect(mark).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
