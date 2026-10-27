import {
  capSchemaTables,
  SCHEMA_TABLES_MAX,
  suiteError,
  type BoundedList,
  type CompletionSchema,
  type DataTypeSpec,
  type ObjectKind,
  type ObjectRef,
  type SchemaInfo,
  type SchemaNode,
  type TableStructure,
} from '@suite/contracts';
import type { Introspector } from '@suite/driver-api';

import type { EventBus } from '#core/services';
import { isReservedDatabase } from '#core/snapshots/names';
import type { RuntimeConnectionManager } from '../connection-manager';
import type { ConnectionRuntime } from '../connection-runtime';
import { SchemaCache, type DropScope, type EntryLevel } from './cache';
import { search, type SearchItem } from './search';
import { readTables } from './tables';

// schema.* (spec 01 §4.4, 02 §5.8): introspection through the connection's `meta` session (origin `app`, so every
// call is a console entry), cached per open connection. The caches go with the connection: they hang off its runtime,
// so a reopened connection starts empty. refresh drops a scope; invalidate (after DDL from any path) drops it all.

export interface SchemaService {
  databases(connectionId: string): Promise<string[]>;
  schemas(connectionId: string, database: string | null): Promise<SchemaInfo[]>;
  objects(
    connectionId: string,
    database: string | null,
    schema: string | null,
    kinds?: ObjectKind[],
  ): Promise<SchemaNode[]>;
  /** Tables and views. `fresh` reads the catalog again and replaces the cached entry. */
  table(ref: ObjectRef, opts?: { fresh?: boolean }): Promise<TableStructure>;
  /**
   * schema.tables (WP 5.8): every table of a scope, as table() describes each, in objects() order, capped by
   * capSchemaTables. Tables not cached yet are read together (readTables) and each is cached as table() caches it.
   */
  tables(
    connectionId: string,
    database: string | null,
    schema: string | null,
    signal: AbortSignal,
  ): Promise<BoundedList<TableStructure>>;
  ddl(ref: ObjectRef): Promise<string>;
  completion(connectionId: string, database: string | null, schema: string | null): Promise<CompletionSchema>;
  /** Built-in types from the dialect, then the database's user-defined ones. */
  types(connectionId: string, database: string | null): Promise<DataTypeSpec[]>;
  /** schema.refresh: drops the scope (all of it when no database is given) and emits schema.invalidated. */
  refresh(connectionId: string, scope: { database?: string | null; schema?: string | null }): void;
  /** Drops every cached entry of a connection, if it is open. Emits nothing: the caller reports the DDL. */
  invalidate(connectionId: string): void;
  /** schema.search: ranked fuzzy matches over the current database's objects. */
  search(
    connectionId: string,
    query: string,
    kinds: ObjectKind[] | undefined,
    limit: number,
  ): Promise<{ items: SearchItem[] }>;
  /** The cache of an open connection (NOT_FOUND when it isn't open), for the search index. */
  cacheOf(connectionId: string): { runtime: ConnectionRuntime; cache: SchemaCache };
}

export interface SchemaServiceDeps {
  connections: RuntimeConnectionManager;
  events: EventBus;
  /** Drops the connection runtime's own structure cache (ConnectionManager.structure). */
  invalidateRuntime(connectionId: string): void;
}

const TABLE_KINDS: ReadonlySet<ObjectKind> = new Set([
  'table',
  'view',
  'materializedView',
  'partition',
  'foreignTable',
]);

const dotted = (schema: string | null, name: string): string => (schema ? `${schema}.${name}` : name);

/** Drivers receive '' as the connection id and never read it (spec 02 §2.3). */
const forDriver = (ref: ObjectRef): ObjectRef => ({ ...ref, connectionId: '' });

export function createSchemaService(deps: SchemaServiceDeps): SchemaService {
  const { connections, events } = deps;
  const caches = new WeakMap<ConnectionRuntime, SchemaCache>();

  function cacheOf(connectionId: string): { runtime: ConnectionRuntime; cache: SchemaCache } {
    const runtime = connections.ready(connectionId);
    let cache = caches.get(runtime);
    if (!cache) {
      cache = new SchemaCache();
      caches.set(runtime, cache);
    }
    return { runtime, cache };
  }

  const databaseOf = (runtime: ConnectionRuntime, database: string | null): string | null =>
    database ?? runtime.defaultDatabase();
  /** A null schema means the session's current one: the same cache entry as naming it. */
  const schemaOf = (runtime: ConnectionRuntime, schema: string | null): string | null =>
    schema ?? runtime.info?.currentSchema ?? null;

  /** Loads through the cache, introspecting on the `meta` session of `database`. */
  function cached<T>(
    connectionId: string,
    key: (runtime: ConnectionRuntime) => {
      key: unknown[];
      level: EntryLevel;
      database: string | null;
      schema: string | null;
      label: string;
    },
    run: (introspector: Introspector) => Promise<T>,
  ): Promise<T> {
    try {
      const { runtime, cache } = cacheOf(connectionId);
      const entry = key(runtime);
      return cache.get(JSON.stringify(entry.key), entry, async () => {
        const meta = await connections.session(connectionId, 'meta', { database: entry.database });
        return meta.introspect(entry.label, run);
      });
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  const tableKey = (runtime: ConnectionRuntime, ref: ObjectRef) => {
    const database = databaseOf(runtime, ref.database);
    const schema = schemaOf(runtime, ref.schema);
    return {
      key: ['table', database, schema, ref.name, ref.kind, ref.signature ?? null],
      level: 'schema' as const,
      database,
      schema,
      label: `Structure of ${dotted(ref.schema, ref.name)}`,
    };
  };

  const service: SchemaService = {
    databases: (connectionId) =>
      cached(
        connectionId,
        (runtime) => ({
          key: ['databases'],
          level: 'connection',
          database: runtime.defaultDatabase(),
          schema: null,
          label: 'Databases',
        }),
        (i) => i.databases(),
        // {brand}'s own copies (a snapshot's, a restore's, a masked clone's staging) are never offered (review of #381).
      ).then((names) => names.filter((name) => !isReservedDatabase(name))),

    schemas: (connectionId, database) =>
      cached(
        connectionId,
        (runtime) => {
          const db = databaseOf(runtime, database);
          return {
            key: ['schemas', db],
            level: 'database',
            database: db,
            schema: null,
            label: `Schemas${db === null ? '' : ` of ${db}`}`,
          };
        },
        (i) => i.schemas(database),
      ),

    async objects(connectionId, database, schema, kinds) {
      const all = await cached(
        connectionId,
        (runtime) => {
          const db = databaseOf(runtime, database);
          const scope = schemaOf(runtime, schema);
          return {
            key: ['objects', db, scope],
            level: 'schema',
            database: db,
            schema: scope,
            label: `Objects in ${scope ?? db ?? 'the database'}`,
          };
        },
        (i) => i.objects({ database, schema }),
      );
      return all
        .filter((node) => !kinds || kinds.includes(node.ref.kind))
        .map((node) => ({ ...node, ref: { ...node.ref, connectionId } }));
    },

    async table(ref, opts = {}) {
      if (!TABLE_KINDS.has(ref.kind))
        throw suiteError('INVALID_INPUT', `schema.table describes tables and views, not ${ref.kind}s`);
      if (opts.fresh) {
        const { runtime, cache } = cacheOf(ref.connectionId);
        cache.delete(JSON.stringify(tableKey(runtime, ref).key));
      }
      const structure = await cached(
        ref.connectionId,
        (runtime) => tableKey(runtime, ref),
        (i) => i.table(forDriver(ref)),
      );
      return { ...structuredClone(structure), ref: { ...structure.ref, connectionId: ref.connectionId } };
    },

    async tables(connectionId, database, schema, signal) {
      // One past the cap is enough for capSchemaTables to know the answer is truncated.
      const nodes = (await service.objects(connectionId, database, schema, ['table'])).slice(
        0,
        SCHEMA_TABLES_MAX + 1,
      );
      const { runtime, cache } = cacheOf(connectionId);
      // Each table's own cache entry: a cached one answers at once; a missing one waits for the read below, so a
      // schema.table call meanwhile shares it, and a failed read leaves nothing behind.
      const waiting: { ref: ObjectRef; resolve(t: TableStructure): void; reject(e: unknown): void }[] = [];
      const entries = nodes.map(({ ref }) => {
        const entry = tableKey(runtime, ref);
        return cache.get(
          JSON.stringify(entry.key),
          entry,
          () => new Promise<TableStructure>((resolve, reject) => waiting.push({ ref, resolve, reject })),
        );
      });
      if (waiting.length > 0)
        try {
          const meta = await connections.session(connectionId, 'meta', {
            database: databaseOf(runtime, database),
          });
          const read = await readTables(
            meta,
            { database, schema },
            waiting.map((w) => w.ref),
            signal,
          );
          waiting.forEach((w, i) => {
            const structure = read[i];
            if (structure) w.resolve(structure);
            else w.reject(suiteError('INTERNAL', `No structure was read for ${w.ref.name}`));
          });
        } catch (error) {
          for (const w of waiting) w.reject(error);
        }
      const structures = await Promise.all(entries);
      return capSchemaTables(
        structures.map((structure) => ({
          ...structuredClone(structure),
          ref: { ...structure.ref, connectionId },
        })),
      );
    },

    ddl: (ref) =>
      cached(
        ref.connectionId,
        (runtime) => {
          const database = databaseOf(runtime, ref.database);
          const schema = schemaOf(runtime, ref.schema);
          return {
            key: ['ddl', database, schema, ref.name, ref.kind, ref.signature ?? null],
            level: 'schema',
            database,
            schema,
            label: `DDL of ${dotted(ref.schema, ref.name)}`,
          };
        },
        (i) => i.ddl(forDriver(ref)),
      ),

    completion: (connectionId, database, schema) =>
      cached(
        connectionId,
        (runtime) => {
          const db = databaseOf(runtime, database);
          const scope = schemaOf(runtime, schema);
          return {
            key: ['completion', db, scope],
            level: 'schema',
            database: db,
            schema: scope,
            label: `Completion data for ${scope ?? db ?? 'the database'}`,
          };
        },
        (i) => i.completion({ database, schema }),
      ),

    async types(connectionId, database) {
      const builtIn = connections.dialect(connectionId).typeCatalog();
      const user = await cached(
        connectionId,
        (runtime) => {
          const db = databaseOf(runtime, database);
          return {
            key: ['types', db],
            level: 'database',
            database: db,
            schema: null,
            label: `Types${db === null ? '' : ` in ${db}`}`,
          };
        },
        (i) => i.types(database),
      );
      return [...builtIn, ...user.map((type) => ({ ...type, userDefined: true }))];
    },

    refresh(connectionId, { database, schema }) {
      const { runtime, cache } = cacheOf(connectionId);
      const named = schema ?? null;
      let scope: DropScope = {};
      if (database != null || named !== null)
        scope = {
          database: databaseOf(runtime, database ?? null),
          ...(named === null ? {} : { schema: named }),
        };
      cache.drop(scope);
      deps.invalidateRuntime(connectionId);
      events.broadcast('schema.invalidated', {
        connectionId,
        database: database ?? null,
        schema: named,
        ref: null,
      });
    },

    invalidate(connectionId) {
      const runtime = connections.info(connectionId) ? connections.ready(connectionId) : null;
      if (runtime) caches.get(runtime)?.drop();
    },

    async search(connectionId, query, kinds, limit) {
      return search(service, connectionId, query, kinds, limit);
    },

    cacheOf,
  };
  return service;
}
