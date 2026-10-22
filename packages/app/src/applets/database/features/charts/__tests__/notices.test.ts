import type { ChartData } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { ResultViewSource } from '#app/shell/types';
import { noticesOf } from '../composables/notices';

// WP 5.15 plan §2.7: what the chart says about how its points came to be, from the core's answer and the result.

const data = (patch: Partial<ChartData>): ChartData => ({
  axis: 'number',
  categories: [],
  series: [{ xs: [1, 2], ys: [1, 2] }],
  other: null,
  rows: 2,
  skipped: 0,
  sampling: null,
  ...patch,
});
const source = { truncated: false, rowCount: 2 } as ResultViewSource;

describe('noticesOf', () => {
  it('says nothing when every point is there', () => {
    expect(noticesOf({ data: data({}), source, columnsChanged: false })).toEqual([]);
  });

  it('says how the core thinned the points, with its numbers', () => {
    const sampled = (sampling: ChartData['sampling']) =>
      noticesOf({ data: data({ sampling, rows: 1_000_000 }), source, columnsChanged: false });
    expect(sampled({ kind: 'minMax', ranges: 25_000 })).toEqual([{ kind: 'minMax', numbers: { shown: 2, rows: 1_000_000 } }]);
    expect(sampled({ kind: 'every', step: 20 })).toEqual([{ kind: 'every', numbers: { step: 20, shown: 2, rows: 1_000_000 } }]);
    expect(sampled({ kind: 'ranges', ranges: 50_000 })).toEqual([{ kind: 'ranges', numbers: { ranges: 50_000 } }]);
    expect(sampled({ kind: 'firstRows', rows: 1_000 })).toEqual([{ kind: 'firstRows', numbers: { rows: 1_000 } }]);
  });

  it('counts the rows in Other and the rows left out, and says when the columns changed or the result was cut', () => {
    const notices = noticesOf({
      data: data({ axis: 'category', categories: ['a'], series: [{ xs: [], ys: [1] }], other: { rows: 7, ys: [3] }, skipped: 4 }),
      source: { ...source, truncated: true, rowCount: 1_000_000 },
      columnsChanged: true,
    });
    expect(notices).toEqual([
      { kind: 'other', numbers: { rows: 7 } },
      { kind: 'skipped', numbers: { rows: 4 } },
      { kind: 'columns', numbers: {} },
      { kind: 'truncated', numbers: { rows: 1_000_000 } },
    ]);
  });
});
