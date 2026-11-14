import { DIFF_HELD_MAX, DIFF_OBJECT_KINDS, DIFF_TTL_MINUTES } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createDiffStore } from '#core/diff/store';
import { scope } from './models';

// Held diffs (WP 5.12 §2.6): random ids, a time limit and a few per target connection.

const entry = (targetId: string) => ({
  targetId,
  source: scope('staging'),
  target: scope('public'),
  options: {
    ignoreWhitespace: true,
    ignoreColumnOrder: true,
    ignoreComments: false,
    ignoreOwner: true,
    ignoreGrants: true,
    ignoreTablespace: true,
    kinds: [...DIFF_OBJECT_KINDS],
    renames: [],
  },
  planned: new Map(),
});

const expired = { code: 'NOT_FOUND', data: { reason: 'diffExpired' } };

describe('the diff store', () => {
  it('holds a diff under a random UUID', () => {
    const store = createDiffStore();
    const a = store.hold(entry('c1'));
    const b = store.hold(entry('c1'));
    expect(a.diffId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a.diffId).not.toBe(b.diffId);
    expect(store.get(a.diffId)).toBe(a);
  });

  it(`forgets a diff after ${DIFF_TTL_MINUTES} minutes`, () => {
    let now = 1_000_000;
    const store = createDiffStore(() => now);
    const { diffId } = store.hold(entry('c1'));
    now += DIFF_TTL_MINUTES * 60_000 - 1;
    expect(store.get(diffId).diffId).toBe(diffId);
    now += 2;
    expect(() => store.get(diffId)).toThrow(expect.objectContaining(expired));
  });

  it(`keeps ${DIFF_HELD_MAX} per target connection, dropping the oldest`, () => {
    const store = createDiffStore();
    const first = store.hold(entry('c1'));
    const other = store.hold(entry('c2'));
    for (let i = 1; i < DIFF_HELD_MAX; i++) store.hold(entry('c1'));
    expect(store.get(first.diffId)).toBe(first);
    store.hold(entry('c1'));
    expect(() => store.get(first.diffId)).toThrow(expect.objectContaining(expired));
    expect(store.get(other.diffId)).toBe(other);
  });

  it('answers diffExpired for an id it never held', () => {
    expect(() => createDiffStore().get('nope')).toThrow(expect.objectContaining(expired));
  });
});
