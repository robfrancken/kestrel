import type { CompletionSchema } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import type { SchemaProvider } from '@suite/sql-editor';

// The editor's schema provider (WP 2.3 item 10): schema.completion for the session's database and schema, cached per
// connection and scope for the whole window (tabs on the same scope share it), dropped on schema.invalidated.
// Columns not in the completion payload come from schema.table.

export interface SchemaScope {
  database: string | null;
  schema: string | null;
}

export interface SchemaCache {
  /** A provider for one tab; `scope()` is read on every load, so it follows the session. */
  provider(connectionId: string, scope: () => SchemaScope): SchemaProvider;
  dispose(): void;
}

const keyOf = (connectionId: string, scope: SchemaScope): string =>
  JSON.stringify([connectionId, scope.database, scope.schema]);

export function createSchemaCache(core: CoreClient): SchemaCache {
  const cache = new Map<
    string,
    { connectionId: string; scope: SchemaScope; value: Promise<CompletionSchema> }
  >();

  const off = core.on('schema.invalidated', (event) => {
    for (const [key, entry] of cache) {
      if (entry.connectionId !== event.connectionId) continue;
      if (event.database !== null && event.database !== entry.scope.database) continue;
      if (event.schema !== null && event.schema !== entry.scope.schema) continue;
      cache.delete(key);
    }
  });

  return {
    provider(connectionId, scope) {
      return {
        load() {
          const current = scope();
          const key = keyOf(connectionId, current);
          let entry = cache.get(key);
          if (!entry) {
            const value = core.schema.completion({ connectionId, ...current });
            entry = { connectionId, scope: current, value };
            cache.set(key, entry);
            // A failed load is not cached: the next completion tries again.
            value.catch(() => {
              if (cache.get(key)?.value === value) cache.delete(key);
            });
          }
          return entry.value;
        },
        async columns(schema, table) {
          const { database } = scope();
          const structure = await core.schema.table({
            ref: { connectionId, database, schema, name: table, kind: 'table' },
          });
          return structure.columns.map((c) => ({ name: c.name, dataType: c.dataType }));
        },
      };
    },
    dispose: off,
  };
}
