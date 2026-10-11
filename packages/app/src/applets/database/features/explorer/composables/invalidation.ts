import { scopeKey } from './tree-model';

// Scoped invalidation (WP 2.1 item 7, acceptance criterion 6): which loaded scopes a schema.invalidated event
// covers, and whether the top level (schema or database list) must reload too. Unloaded scopes load when opened.

export interface Invalidation {
  connectionId: string;
  database: string | null;
  schema: string | null;
  ref: { database: string | null; schema: string | null } | null;
}

export function affectedScopes(
  event: Invalidation,
  state: { database: string | null; schemas: boolean; loaded: readonly string[] },
): { top: boolean; keys: string[] } {
  const target = event.ref ?? event;
  const database = target.database ?? (state.schemas ? state.database : null);
  if (target.schema !== null || event.ref !== null) {
    const key = scopeKey(state.schemas ? database : target.database, target.schema);
    return { top: false, keys: state.loaded.filter((k) => k === key) };
  }
  if (event.database === null) return { top: true, keys: [...state.loaded] };
  if (!state.schemas)
    return { top: false, keys: state.loaded.filter((k) => k === scopeKey(event.database, null)) };
  if (event.database !== state.database) return { top: false, keys: [] };
  return { top: true, keys: state.loaded.filter((k) => k.startsWith(`${event.database}\u0000`)) };
}
