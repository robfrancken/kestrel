import { suiteError } from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';

import { defineHandlers } from '../server/handlers';

// savedQueries.* (spec 02 §5.17). New queries and folders get ids; queries get createdAt and updatedAt. A save without
// `meta` keeps the stored one (WP 5.15), so saving a query's SQL keeps its chart.

export default defineHandlers({
  'savedQueries.list': (_params, { services }) => services.store.savedQueries.list(),
  'savedQueries.save': ({ query }, { services: { store } }) => {
    const existing =
      query.id === undefined ? undefined : store.savedQueries.list().queries.find((q) => q.id === query.id);
    if (query.id !== undefined && !existing)
      throw suiteError('NOT_FOUND', `Saved query ${query.id} not found`);
    const now = new Date().toISOString();
    const meta = query.meta ?? existing?.meta;
    return store.savedQueries.save({
      ...query,
      ...(meta ? { meta } : {}),
      id: existing?.id ?? uuidv7(),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
  },
  'savedQueries.delete': ({ id }, { services: { store } }) => {
    if (!store.savedQueries.list().queries.some((q) => q.id === id))
      throw suiteError('NOT_FOUND', `Saved query ${id} not found`);
    store.savedQueries.delete(id);
  },
  'savedQueries.saveFolder': ({ folder }, { services: { store } }) => {
    if (folder.id !== undefined && !store.savedQueries.list().folders.some((f) => f.id === folder.id))
      throw suiteError('NOT_FOUND', `Folder ${folder.id} not found`);
    return store.savedQueries.saveFolder({ ...folder, id: folder.id ?? uuidv7() });
  },
  'savedQueries.deleteFolder': ({ id }, { services: { store } }) => {
    if (!store.savedQueries.list().folders.some((f) => f.id === id))
      throw suiteError('NOT_FOUND', `Folder ${id} not found`);
    store.savedQueries.deleteFolder(id);
  },
  'savedQueries.move': ({ items }, { services }) => services.store.savedQueries.move(items),
});
