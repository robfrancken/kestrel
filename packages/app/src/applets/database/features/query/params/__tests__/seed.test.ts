import { findParameters } from '@suite/sql-tools';
import { describe, expect, it } from 'vitest';

import { seedFromBindings } from '../seed';

// WP 5.13 Q8: a hand-off's bindings the core couldn't fill into its SQL prefill the values dialog, but only when the
// SQL's parameters are exactly that many bare `?`; otherwise they stay unfilled and the banner says so.

const found = (sql: string) => findParameters(sql, 'sqlite');

describe('a hand-off’s bindings as the values dialog’s drafts', () => {
  it('seed exactly that many bare ?, as keys 1…n, each by its type', () => {
    expect(seedFromBindings(found('SELECT ? AS a, ? AS b, ? AS c'), [42, 'Ada', null])).toEqual({
      '1': { text: '42', type: 'number', isNull: false },
      '2': { text: 'Ada', type: 'text', isNull: false },
      '3': { text: '', type: 'auto', isNull: true },
    });
  });

  it('seed nothing when the count differs, a placeholder is named, or there are no bindings', () => {
    expect(seedFromBindings(found('SELECT ? AS a'), [1, 2])).toBeNull();
    expect(seedFromBindings(found('SELECT :id AS a'), [1])).toBeNull();
    expect(seedFromBindings(found('SELECT ? AS a'), [])).toBeNull();
  });
});
