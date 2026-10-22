import { describe, expect, it } from 'vitest';

import type { ResultViewSource } from '#app/shell/types';
import { pickSource } from '../model/source';

// WP 5.15 plan §2.4: which of the query tab's results the chart draws.

const source = (id: string, statementIndex: number | null, pinned = false): ResultViewSource => ({
  id,
  resultId: id,
  title: id,
  pinned,
  statementIndex,
  columns: [],
  complete: true,
  rowCount: 1,
  truncated: false,
});

describe('pickSource', () => {
  const results = [source('pinned', 1, true), source('first', 0), source('second', 1)];

  it('takes the result the chart was opened from while it is there', () => {
    expect(pickSource(results, 'second', 0)?.id).toBe('second');
  });

  it("then the latest run's result of the same statement, never a pinned one", () => {
    expect(pickSource(results, null, 1)?.id).toBe('second');
    expect(pickSource(results, 'gone', 0)?.id).toBe('first');
  });

  it('then the first result, and nothing without results', () => {
    expect(pickSource(results, null, 7)?.id).toBe('pinned');
    expect(pickSource([], 'x', 0)).toBeNull();
  });
});
