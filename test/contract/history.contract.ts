import { expect } from 'vitest';

import { contract } from './_harness';

// history.* (spec 02 §5.16). Owner: WP 1.7. Entries are written by query runs (WP 1.6), so these cases start from
// whatever the target has: the mock's fixtures, or nothing in a fresh core.

contract('history', ({ test }) => {
  test('searches newest first within the limit', async ({ core }) => {
    const found = await core.history.search({ limit: 5 });
    expect(found.length).toBeLessThanOrEqual(5);
    const times = found.map((e) => e.executedAt);
    expect(times).toEqual([...times].sort().reverse());
  });

  test('treats FTS syntax in the search text literally', async ({ core }) => {
    for (const text of ['"', 'NEAR(a b)', 'a*', '-x', 'col:val', 'AND OR NOT'])
      expect(await core.history.search({ text, limit: 5 })).toEqual(expect.any(Array));
  });

  test('deletes entries and clears everything', async ({ core }) => {
    const [first] = await core.history.search({ limit: 1 });
    await core.history.delete({ ids: first ? [first.id] : ['no-such-entry'] });
    if (first) expect((await core.history.search({ limit: 500 })).map((e) => e.id)).not.toContain(first.id);
    await core.history.clear({});
    expect(await core.history.search({ limit: 5 })).toEqual([]);
  });
});
