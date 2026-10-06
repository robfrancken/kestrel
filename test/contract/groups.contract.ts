import { expect } from 'vitest';

import { contract } from './_harness';

// groups.* (spec 02 §5.5). Owner: WP 1.7.

contract('groups', ({ test }) => {
  test('creates, renames, reorders and deletes a group, moving its children', async ({ core }) => {
    const parent = await core.groups.save({
      group: { name: 'Parent', parentId: null, order: 0, collapsed: false },
    });
    const child = await core.groups.save({
      group: { name: 'Child', parentId: parent.id, order: 0, collapsed: false },
    });
    const renamed = await core.groups.save({ group: { ...parent, name: 'Renamed', collapsed: true } });
    expect(renamed).toEqual({ ...parent, name: 'Renamed', collapsed: true });
    await core.groups.reorder({ items: [{ id: child.id, parentId: parent.id, order: 3 }] });
    await core.groups.delete({ id: parent.id, moveChildrenTo: null });
    const { groups } = await core.connections.list();
    expect(groups.find((g) => g.id === parent.id)).toBeUndefined();
    expect(groups.find((g) => g.id === child.id)).toMatchObject({ parentId: null, order: 3 });
  });

  test('answers NOT_FOUND for an unknown group and INVALID_INPUT for an unknown parent', async ({ core }) => {
    await expect(
      core.groups.save({
        group: { id: 'no-such-group', name: 'x', parentId: null, order: 0, collapsed: false },
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      core.groups.save({ group: { name: 'x', parentId: 'no-such-group', order: 0, collapsed: false } }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(core.groups.delete({ id: 'no-such-group', moveChildrenTo: null })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
