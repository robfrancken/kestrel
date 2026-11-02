import type { SyncEntityKind } from '@suite/contracts';

import { connectionsAdapter } from './connections';
import { groupsAdapter } from './groups';
import { savedQueriesAdapter, savedQueryFoldersAdapter } from './saved-queries';
import { settingsAdapter } from './settings';
import { snippetsAdapter } from './snippets';
import type { EntityAdapter } from './types';

/** An adapter whose data the engine treats as opaque: it only ever hands an adapter its own parse's output. */
const erase = <T>(adapter: EntityAdapter<T>): EntityAdapter<unknown> => adapter;

/**
 * Every adapter, in the order imports apply (WP 5.20 plan §3.5): groups and folders before what refers to them,
 * connections before snippets and saved queries. Deletions of groups and folders go last, after what they held moved.
 */
export const ADAPTERS: readonly EntityAdapter<unknown>[] = [
  erase(groupsAdapter),
  erase(savedQueryFoldersAdapter),
  erase(connectionsAdapter),
  erase(snippetsAdapter),
  erase(savedQueriesAdapter),
  settingsAdapter,
];

export const adapterOf = (kind: SyncEntityKind): EntityAdapter<unknown> =>
  ADAPTERS.find((adapter) => adapter.kind === kind)!;

export type { AdapterContext, EntityAdapter } from './types';
