import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '../runtime/define';

export default defineMockHandlers({
  'groups.save': ({ group }, { mock }) => {
    if (group.id !== undefined && !mock.groups.has(group.id))
      throw suiteError('NOT_FOUND', `Group ${group.id} not found`);
    if (group.parentId !== null && !mock.groups.has(group.parentId))
      throw suiteError('INVALID_INPUT', `Parent group ${group.parentId} not found`);
    const saved = { ...group, id: group.id ?? mock.id() };
    mock.groups.set(saved.id, saved);
    return structuredClone(saved);
  },
  'groups.delete': ({ id, moveChildrenTo }, { mock }) => {
    if (!mock.groups.delete(id)) throw suiteError('NOT_FOUND', `Group ${id} not found`);
    for (const group of mock.groups.values()) if (group.parentId === id) group.parentId = moveChildrenTo;
    for (const connection of mock.connections.values())
      if (connection.groupId === id) connection.groupId = moveChildrenTo;
  },
  'groups.reorder': ({ items }, { mock }) => {
    for (const { id, parentId, order } of items) {
      const group = mock.groups.get(id);
      if (group) Object.assign(group, { parentId, order });
    }
  },
});
