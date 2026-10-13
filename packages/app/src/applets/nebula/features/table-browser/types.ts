import type { FilterGroup, ObjectKind, ObjectRef, SortSpec } from '@suite/contracts';

// The `table` tab's payload (WP 2.2 item 1). Small per-tab state lives here so it survives a restart (spec 03 §6).

export interface TablePayload {
  ref: ObjectRef;
  filters: FilterGroup | null;
  sort: SortSpec[];
  /** Zero-based. */
  page: number;
  /** null: the `grid.pageSize` setting. */
  pageSize: number | null;
  filtersOpen: boolean;
}

/** Kinds whose rows the table browser shows (spec WP 2.2 item 12). */
export const DATA_KINDS: ReadonlySet<ObjectKind> = new Set(['table', 'view', 'materializedView']);

/** Kinds that can be edited when they have a key. */
export const EDITABLE_KINDS: ReadonlySet<ObjectKind> = new Set(['table', 'partition']);

/** A plain copy (no Vue proxies) of JSON data, for RPC params and payloads. */
export const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export const sameRef = (a: ObjectRef, b: ObjectRef): boolean =>
  a.connectionId === b.connectionId &&
  a.database === b.database &&
  a.schema === b.schema &&
  a.name === b.name &&
  a.kind === b.kind;

export function normalizePayload(raw: unknown): TablePayload {
  const p = (raw ?? {}) as Partial<TablePayload> & { ref: ObjectRef };
  return {
    ref: p.ref,
    filters: p.filters ?? null,
    sort: Array.isArray(p.sort) ? p.sort : [],
    page: typeof p.page === 'number' && p.page >= 0 ? Math.floor(p.page) : 0,
    pageSize: typeof p.pageSize === 'number' ? p.pageSize : null,
    filtersOpen: p.filtersOpen === true,
  };
}
