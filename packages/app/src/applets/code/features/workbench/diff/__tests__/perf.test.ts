import type { CodeValueNode } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { diffValues, type TreeDiff } from '../tree';

// Query-lens design §6.2 and the plan's Review Focus 4: two results of over 1 MB of JSON each diff in under 200 ms.

const MODELS = 5000;
const str = (value: string): CodeValueNode => ({
  type: 'string',
  value,
  length: value.length,
  truncated: false,
});
const int = (value: number): CodeValueNode => ({ type: 'int', value: String(value) });

/** User `i` as one run loads it: every run gives its objects new ids, and `renamed` users have a new name. */
function user(i: number, run: number, renamed: boolean): CodeValueNode {
  const attributes: Record<string, CodeValueNode> = {
    id: int(i + 1),
    team_id: int(i % 40),
    name: str(renamed ? `User ${i} (renamed)` : `User ${i}`),
    email: str(`user${i}@example.com`),
    status: str(i % 3 ? 'active' : 'invited'),
    age: int(20 + (i % 50)),
    score: { type: 'float', value: (i % 100) / 4 },
    admin: { type: 'bool', value: i % 17 === 0 },
    created_at: {
      type: 'date',
      class: 'Illuminate\\Support\\Carbon',
      iso: '2026-10-19T10:00:00+00:00',
      timezone: 'UTC',
    },
    deleted_at: { type: 'null' },
  };
  return {
    type: 'model',
    class: 'App\\Models\\User',
    id: run * 100_000 + i,
    key: i + 1,
    exists: true,
    attributes: Object.entries(attributes).map(([key, value]) => ({ key, value })),
    relations: [],
    truncated: false,
  };
}

/** `User::all()`: in the second run five users are renamed and the database returns them in another order. */
function users(run: number): CodeValueNode {
  const order = Array.from({ length: MODELS }, (_, i) => i);
  if (run === 2) order.reverse();
  return {
    type: 'collection',
    class: 'Illuminate\\Database\\Eloquent\\Collection',
    id: run,
    count: MODELS,
    items: order.map((i, key) => ({ key, value: user(i, run, run === 2 && i % 1000 === 7) })),
    truncated: false,
  };
}

const changed = (diff: TreeDiff | null): number =>
  diff?.kind === 'children' ? diff.entries.filter((entry) => entry.diff.kind !== 'same').length : 0;

describe('the diff budget', () => {
  it('diffs two results of over 1 MB of JSON in under 200 ms', () => {
    const [before, after] = [users(1), users(2)];
    expect(JSON.stringify(before).length).toBeGreaterThan(1_000_000);
    // Warm up the JIT, then take the best of five, as the other test files share the CPU.
    for (let warmUp = 0; warmUp < 3; warmUp++) diffValues(users(1), users(2));
    let best = Infinity;
    for (let attempt = 0; attempt < 5; attempt++) {
      const start = performance.now();
      const diff = diffValues(before, after);
      best = Math.min(best, performance.now() - start);
      expect(changed(diff)).toBe(5);
    }
    expect(best).toBeLessThan(200);
  });
});
