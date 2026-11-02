import { SavedQueryFolderSchema, SavedQuerySchema } from '@suite/contracts';
import type { z } from 'zod';

import type { EntityAdapter } from './types';

// Saved queries and their folders (WP 5.20 plan §3.1): everything but the timestamps, which are this computer's.

const PortableQuerySchema = SavedQuerySchema.omit({ id: true, createdAt: true, updatedAt: true });
const PortableFolderSchema = SavedQueryFolderSchema.omit({ id: true });
export type PortableQuery = z.output<typeof PortableQuerySchema>;
export type PortableFolder = z.output<typeof PortableFolderSchema>;

export const savedQueriesAdapter: EntityAdapter<PortableQuery> = {
  kind: 'savedQuery',
  list: (ctx) =>
    new Map(
      ctx.store.savedQueries.list().queries.map((query) => [query.id, PortableQuerySchema.parse(query)]),
    ),
  parse: (_id, data) => PortableQuerySchema.parse(data),
  apply(ctx, id, incoming) {
    const local = ctx.store.savedQueries.list().queries.find((query) => query.id === id);
    const now = ctx.now();
    ctx.store.savedQueries.save({ ...incoming, id, createdAt: local?.createdAt ?? now, updatedAt: now });
  },
  remove: (ctx, id) => ctx.store.savedQueries.delete(id),
  name: (_id, data) => data.name,
};

export const savedQueryFoldersAdapter: EntityAdapter<PortableFolder> = {
  kind: 'savedQueryFolder',
  list: (ctx) =>
    new Map(
      ctx.store.savedQueries.list().folders.map((folder) => [folder.id, PortableFolderSchema.parse(folder)]),
    ),
  parse: (_id, data) => PortableFolderSchema.parse(data),
  apply: (ctx, id, incoming) => void ctx.store.savedQueries.saveFolder({ ...incoming, id }),
  // Its queries and subfolders move to its parent, as a deletion here would leave them.
  remove: (ctx, id) => ctx.store.savedQueries.deleteFolder(id),
  name: (_id, data) => data.name,
};
