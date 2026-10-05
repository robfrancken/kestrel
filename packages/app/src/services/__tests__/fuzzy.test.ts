import { describe, expect, it } from 'vitest';

import { fuzzyMatch } from '../fuzzy';

describe('fuzzyMatch', () => {
  it('matches characters in order, case-insensitively, and reports their indexes', () => {
    expect(fuzzyMatch('Toggle sidebar', 'tsb')?.indexes).toEqual([0, 7, 11]);
    expect(fuzzyMatch('Toggle sidebar', 'bst')).toBeNull();
    expect(fuzzyMatch('anything', '  ')).toEqual({ score: 0, indexes: [] });
  });

  it('ranks prefix and contiguous matches above scattered ones', () => {
    const prefix = fuzzyMatch('Close tab', 'clo')?.score ?? 0;
    const inside = fuzzyMatch('Reopen closed tab', 'clo')?.score ?? 0;
    const scattered = fuzzyMatch('Copy all lines out', 'clo')?.score ?? 0;
    expect(prefix).toBeGreaterThan(inside);
    expect(inside).toBeGreaterThan(scattered);
  });
});
