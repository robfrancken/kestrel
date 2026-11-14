import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '../runtime/define';

const byOrder = <T extends { order: number; name: string }>(a: T, b: T): number =>
  a.order - b.order || a.name.localeCompare(b.name);

export default defineMockHandlers({
  'savedQueries.list': (_params, { mock }) => ({
    queries: [...mock.savedQueries.values()].sort(byOrder).map((q) => structuredClone(q)),
    folders: [...mock.folders.values()].sort(byOrder).map((f) => structuredClone(f)),
  }),
  'savedQueries.save': ({ query }, { mock }) => {
    const existing = query.id === undefined ? undefined : mock.savedQueries.get(query.id);
    if (query.id !== undefined && !existing)
      throw suiteError('NOT_FOUND', `Saved query ${query.id} not found`);
    const now = mock.iso();
    // WP 5.15: a save without `meta` keeps the stored one, as the core does.
    const meta = query.meta ?? existing?.meta;
    const saved = {
      ...query,
      ...(meta ? { meta } : {}),
      id: existing?.id ?? mock.id(),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    mock.savedQueries.set(saved.id, saved);
    mock.persist('savedQueries');
    return structuredClone(saved);
  },
  'savedQueries.delete': ({ id }, { mock }) => {
    if (!mock.savedQueries.delete(id)) throw suiteError('NOT_FOUND', `Saved query ${id} not found`);
    mock.persist('savedQueries');
  },
  'savedQueries.saveFolder': ({ folder }, { mock }) => {
    if (folder.id !== undefined && !mock.folders.has(folder.id))
      throw suiteError('NOT_FOUND', `Folder ${folder.id} not found`);
    const saved = { ...folder, id: folder.id ?? mock.id() };
    mock.folders.set(saved.id, saved);
    mock.persist('savedQueries');
    return structuredClone(saved);
  },
  'savedQueries.deleteFolder': ({ id }, { mock }) => {
    const folder = mock.folders.get(id);
    if (!folder) throw suiteError('NOT_FOUND', `Folder ${id} not found`);
    mock.folders.delete(id);
    for (const query of mock.savedQueries.values())
      if (query.folderId === id) query.folderId = folder.parentId;
    for (const child of mock.folders.values()) if (child.parentId === id) child.parentId = folder.parentId;
    mock.persist('savedQueries');
  },
  'savedQueries.move': ({ items }, { mock }) => {
    for (const { id, folderId, order } of items) {
      const query = mock.savedQueries.get(id);
      if (query) Object.assign(query, { folderId, order });
    }
    mock.persist('savedQueries');
  },
});
