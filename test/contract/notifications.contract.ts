import { expect } from 'vitest';

import { contract } from './_harness';

// notifications.* (suite principles §7). Owner: F4 (WP 11.4). The mock's scenarios may seed some; the core starts empty.

contract('notifications', ({ test }) => {
  test('the core starts with no notifications', async ({ core, target }) => {
    const list = await core.notifications.list();
    if (target === 'core') expect(list).toEqual([]);
    else expect(Array.isArray(list)).toBe(true);
  });

  test('markRead marks every notification read', async ({ core }) => {
    await core.notifications.markRead({});
    expect((await core.notifications.list()).every((n) => n.read)).toBe(true);
  });
});
