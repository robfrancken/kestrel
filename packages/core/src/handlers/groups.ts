import { ftError } from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';

import { defineHandlers } from '../server/handlers';
import type { AppStore } from '../store/types';

// groups.* (spec 02 §5.5).

const exists = (store: AppStore, id: string): boolean => store.groups.list().some((g) => g.id === id);

export default defineHandlers({
  'groups.save': ({ group }, { services: { store } }) => {
    if (group.id !== undefined && !exists(store, group.id))
      throw ftError('NOT_FOUND', `Group ${group.id} not found`);
    if (group.parentId !== null && (group.parentId === group.id || !exists(store, group.parentId)))
      throw ftError('INVALID_INPUT', `Parent group ${group.parentId} not found`);
    return store.groups.save({ ...group, id: group.id ?? uuidv7() });
  },
  'groups.delete': ({ id, moveChildrenTo }, { services: { store } }) => {
    if (!exists(store, id)) throw ftError('NOT_FOUND', `Group ${id} not found`);
    if (moveChildrenTo !== null && (moveChildrenTo === id || !exists(store, moveChildrenTo)))
      throw ftError('INVALID_INPUT', `Group ${moveChildrenTo} not found`);
    store.groups.delete(id, moveChildrenTo);
  },
  'groups.reorder': ({ items }, { services }) => services.store.groups.reorder(items),
});
