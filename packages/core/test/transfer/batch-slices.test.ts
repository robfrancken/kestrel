import type { CellValue } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { BATCH_MAX_BYTES, slicesOf } from '#core/transfer/export/sources';

// The review of #374 (the coordinator's decision): a streamed read hands its sink at most about 16 MiB of rows at a
// time, however wide the rows the driver's batch of DRIVER_BATCH_ROWS holds, the rows in order and none lost.

describe('a driver batch handed on', () => {
  it('is cut into slices of about 16 MiB, in order, every row once', () => {
    const wide = 'x'.repeat(1024 * 1024);
    const rows: CellValue[][] = Array.from({ length: 40 }, (_, n) => [n, wide]);
    const slices = slicesOf(rows);
    expect(slices.length).toBeGreaterThanOrEqual(3);
    expect(slices.flat()).toEqual(rows);
    for (const slice of slices) expect(slice.length * wide.length).toBeLessThanOrEqual(BATCH_MAX_BYTES);
  });

  it('is one slice when it is small, and a row past the bound is a slice of its own', () => {
    const rows: CellValue[][] = [
      [1, 'a'],
      [2, { $t: 'json', v: '{}' }],
      [3, null],
    ];
    expect(slicesOf(rows)).toEqual([rows]);
    const huge: CellValue[][] = [['y'.repeat(BATCH_MAX_BYTES + 1)], ['z']];
    expect(slicesOf(huge)).toEqual([[huge[0]], [huge[1]]]);
  });
});
