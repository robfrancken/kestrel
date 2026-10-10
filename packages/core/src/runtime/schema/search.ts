import type { ObjectKind, ObjectRef } from '@suite/contracts';
import fuzzysort, { type Prepared } from 'fuzzysort';

import type { SchemaService } from './service';

// schema.search (spec 02 §5.8, acceptance criterion 9): fuzzy matching over every object of the current database,
// across its non-system schemas. The index is built on the first search after a drop of the connection's cache (it
// is an `index` entry, so every refresh and every invalidation drops it) and reuses the cached object lists.

export interface SearchItem {
  ref: ObjectRef;
  score: number;
  highlights: number[];
}

interface Target {
  ref: ObjectRef;
  prepared: Prepared;
}

async function buildIndex(schema: SchemaService, connectionId: string, database: string | null) {
  const schemas = await schema.schemas(connectionId, database);
  const scopes = schemas.length > 0 ? schemas.filter((s) => !s.isSystem).map((s) => s.name) : [null];
  const lists = await Promise.all(scopes.map((name) => schema.objects(connectionId, database, name)));
  return lists.flat().map((node): Target => ({ ref: node.ref, prepared: fuzzysort.prepare(node.ref.name) }));
}

export async function search(
  schema: SchemaService,
  connectionId: string,
  query: string,
  kinds: ObjectKind[] | undefined,
  limit: number,
): Promise<{ items: SearchItem[] }> {
  const { runtime, cache } = schema.cacheOf(connectionId);
  const needle = query.trim();
  if (needle === '') return { items: [] };
  const database = runtime.defaultDatabase();
  const targets = await cache.get(
    JSON.stringify(['searchIndex', database]),
    { level: 'index', database, schema: null },
    () => buildIndex(schema, connectionId, database),
  );
  const pool = kinds ? targets.filter((t) => kinds.includes(t.ref.kind)) : targets;
  const found = fuzzysort.go(needle, pool, { key: (t) => t.prepared, limit, threshold: 0 });
  const items = found.map((result) => ({
    ref: result.obj.ref,
    score: result.score,
    highlights: [...result.indexes],
  }));
  // Equal scores in name order, so results are stable.
  items.sort((a, b) => b.score - a.score || a.ref.name.localeCompare(b.ref.name));
  return { items };
}
