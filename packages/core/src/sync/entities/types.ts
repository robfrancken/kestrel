import type { ConnectionDraft, SyncEntityKind, SyncHoldReason } from '@suite/contracts';

import type { AppStore } from '#core/store/types';
import type { SyncEnvelope } from '../format';
import type { PortableConnection } from './connections';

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
  /** PR 6: a stored connection now reaches another endpoint (connections.save's forgetEndpoint). */
  onEndpointChanged?: (id: string) => void;
  /**
   * PR 5: stores what of a connection's sealed block opens here (sync/secrets.ts). It never deletes a stored secret;
   * without it, nothing is stored. Rejects when one couldn't be stored (the rest are).
   */
  importSecrets?: (id: string, incoming: PortableConnection, secrets: SealedSecrets | null) => Promise<void>;
}

/**
 * Thrown by `apply` when the version can't be applied as it stands and must wait for the user: the engine holds it with
 * `reasons`, as if the guard had (review of #515, item 3).
 */
export class SyncHold extends Error {
  constructor(readonly reasons: SyncHoldReason[]) {
    super(`Held: ${reasons.join(', ')}`);
  }
}

/** A connection's sealed secrets block, as the folder carries it (PR 5 seals and opens it). */
export type SealedSecrets = NonNullable<SyncEnvelope['secrets']>;

export interface EntityAdapter<T> {
  kind: SyncEntityKind;
  /** The portable data of every entity of this kind here, by id: never a per-machine field or a timestamp. */
  list(ctx: AdapterContext): Map<string, T>;
  /** The folder's data for `id`, checked and stripped of unknown keys; throws when it doesn't fit. */
  parse(id: string, data: unknown): T;
  /**
   * Stores `incoming` with this computer's per-machine fields; throws when it can't be stored as it is. `secrets` is the
   * folder version's sealed block (PR 5 opens it), null without one.
   */
  apply(ctx: AdapterContext, id: string, incoming: T, secrets: SealedSecrets | null): void | Promise<void>;
  /** Removes the entity here. */
  remove(ctx: AdapterContext, id: string): void;
  /** The entity's name for the review list. */
  name(id: string, data: T): string;
  /** Whether a block sealed for `sealedFor` still fits `local` (the same endpoint); kinds without secrets leave it out. */
  keepsSecrets?(local: T, sealedFor: T): boolean;
}
