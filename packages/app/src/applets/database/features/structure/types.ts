import type { ObjectRef } from '@suite/contracts';

// The structure tab's payload (persisted with the workspace, so plain JSON).
export type StructurePayload =
  | { mode: 'edit'; ref: ObjectRef }
  | { mode: 'create'; connectionId: string; database: string | null; schema: string | null };

export const sameObject = (a: ObjectRef, b: ObjectRef): boolean =>
  a.connectionId === b.connectionId &&
  a.database === b.database &&
  (a.schema ?? null) === (b.schema ?? null) &&
  a.name === b.name &&
  a.kind === b.kind &&
  (a.signature ?? null) === (b.signature ?? null);

/** Tables and table-like kinds with a full structure; views show Columns, DDL and Info only. */
export const isRelation = (ref: ObjectRef): boolean =>
  ref.kind === 'table' || ref.kind === 'partition' || ref.kind === 'foreignTable';

/** What schema.table can describe. */
export const hasStructure = (ref: ObjectRef): boolean =>
  isRelation(ref) || ref.kind === 'view' || ref.kind === 'materializedView';

/** A plain copy of tab or store state, safe to post over the core's port (reactive proxies aren't cloneable). */
export const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
