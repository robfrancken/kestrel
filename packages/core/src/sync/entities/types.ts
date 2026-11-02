import type { ConnectionDraft, SyncEntityKind } from '@suite/contracts';

import type { AppStore } from '#core/store/types';

// One adapter per entity kind (WP 5.20 plan §3.6): what of an entity syncs, how the folder's version is checked, and how
// it is stored with this computer's own fields. Data from the folder is parsed with a zod object before anything is
// spread or merged (review of #495: a `__proto__` key is then just an own property, never a prototype).

export interface AdapterContext {
  store: AppStore;
  /** The `options` keys an engine's driver declares as files: paths on this computer, never synced. */
  fileOptions: (engine: string) => ReadonlySet<string>;
  /** Throws when a connection may not be stored as it is: connections.save's checks (runtime/runnable.ts). */
  validateConnection: (draft: ConnectionDraft) => void;
  now: () => string;
}

export interface EntityAdapter<T> {
  kind: SyncEntityKind;
  /** The portable data of every entity of this kind here, by id: never a per-machine field or a timestamp. */
  list(ctx: AdapterContext): Map<string, T>;
  /** The folder's data for `id`, checked and stripped of unknown keys; throws when it doesn't fit. */
  parse(id: string, data: unknown): T;
  /** Stores `incoming` with this computer's per-machine fields; throws when it can't be stored as it is. */
  apply(ctx: AdapterContext, id: string, incoming: T): void;
  /** Removes the entity here. */
  remove(ctx: AdapterContext, id: string): void;
  /** The entity's name for the review list. */
  name(id: string, data: T): string;
}
