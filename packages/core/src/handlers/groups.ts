import { suiteError, type ConnectionGroup } from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';

import { defineHandlers } from '../server/handlers';
import type { AppStore } from '../store/types';

// groups.* (spec 02 §5.5). A group may never become its own ancestor.

const exists = (store: AppStore, id: string): boolean => store.groups.list().some((g) => g.id === id);

/** Throws INVALID_INPUT if applying `moves` (id → new parentId) would put any group inside itself. */
function assertNoCycle(groups: ConnectionGroup[], moves: Map<string, string | null>): void {
  const parentOf = new Map(
    groups.map((g) => [g.id, moves.has(g.id) ? (moves.get(g.id) ?? null) : g.parentId]),
  );
  for (const id of moves.keys()) {
    const seen = new Set<string>([id]);
    for (let parent = parentOf.get(id) ?? null; parent !== null; parent = parentOf.get(parent) ?? null) {
      if (seen.has(parent)) throw suiteError('INVALID_INPUT', 'A group cannot be inside itself');
      seen.add(parent);
    }
  }
}

export default defineHandlers({
  'groups.save': ({ group }, { services: { store } }) => {
    if (group.id !== undefined && !exists(store, group.id))
      throw suiteError('NOT_FOUND', `Group ${group.id} not found`);
    if (group.parentId !== null && !exists(store, group.parentId))
      throw suiteError('INVALID_INPUT', `Parent group ${group.parentId} not found`);
    const id = group.id ?? uuidv7();
    assertNoCycle(store.groups.list(), new Map([[id, group.parentId]]));
    return store.groups.save({ ...group, id });
  },
  'groups.delete': ({ id, moveChildrenTo }, { services: { store } }) => {
    if (!exists(store, id)) throw suiteError('NOT_FOUND', `Group ${id} not found`);
    if (moveChildrenTo !== null && (moveChildrenTo === id || !exists(store, moveChildrenTo)))
      throw suiteError('INVALID_INPUT', `Group ${moveChildrenTo} not found`);
    store.groups.delete(id, moveChildrenTo);
  },
  'groups.reorder': ({ items }, { services: { store } }) => {
    assertNoCycle(store.groups.list(), new Map(items.map((item) => [item.id, item.parentId])));
    store.groups.reorder(items);
  },
});
