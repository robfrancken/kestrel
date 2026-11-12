import type {
  CompletionSchema,
  DataTypeSpec,
  ObjectKind,
  ObjectRef,
  SchemaInfo,
  SchemaNode,
  TableStructure,
} from '@suite/contracts';
import type { IntrospectOptions, Introspector } from '@suite/driver-api';

import { reportingCatalog, type Catalog } from './introspect/catalog';
import { COMPLETION_CAP_BYTES, loadCompletion } from './introspect/completion';
import { listDatabases, listSchemas } from './introspect/databases';
import { objectDdl } from './introspect/ddl';
import { listObjects } from './introspect/objects';
import { POSTGRES_CATALOG_SQL, type CatalogSql } from './introspect/sql';
import { buildStructure, loadScopeCatalogs, loadTableCatalog } from './introspect/table';
import { estimateCount, listTypes } from './introspect/types';

// The Postgres Introspector (spec 02 §7.4, WP 1.1 item 7): set-based pg_catalog queries, never information_schema.
// Each query is reported to `opts.onStatement` for the console log (SQL-12), as written: without its `asJson` wrapper.
// The queries come from `sql`, so a profile whose catalogs differ (CockroachDB, WP 5.6) can replace some of them.

export class PostgresIntrospector implements Introspector {
  /**
   * Every table, view and materialized view of a scope, as `table()` builds each, in seven catalog queries (WP 5.12).
   * Only over Postgres's own queries: a profile that replaces some (CockroachDB) also builds its structures its own
   * way, so it keeps the core's per-table path.
   */
  readonly tables?: Introspector['tables'];

  constructor(
    protected readonly catalog: Catalog,
    private readonly completionCapBytes = COMPLETION_CAP_BYTES,
    protected readonly sql: CatalogSql = POSTGRES_CATALOG_SQL,
  ) {
    if (sql === POSTGRES_CATALOG_SQL)
      this.tables = async (scope, opts) =>
        (await loadScopeCatalogs(this.on(opts), sql, scope)).map((t) => buildStructure(catalog.database, t));
  }

  /** The catalog, reporting each query to `opts.onStatement` when there is one. */
  protected on(opts?: IntrospectOptions): Catalog {
    return reportingCatalog(this.catalog, opts);
  }

  databases(opts?: IntrospectOptions): Promise<string[]> {
    return listDatabases(this.on(opts), this.sql);
  }

  schemas(database: string | null, opts?: IntrospectOptions): Promise<SchemaInfo[]> {
    return listSchemas(this.on(opts), this.sql, database);
  }

  objects(
    scope: { database: string | null; schema: string | null },
    kinds?: ObjectKind[],
    opts?: IntrospectOptions,
  ): Promise<SchemaNode[]> {
    return listObjects(this.on(opts), this.sql, scope, kinds);
  }

  async table(ref: ObjectRef, opts?: IntrospectOptions): Promise<TableStructure> {
    return buildStructure(this.catalog.database, await loadTableCatalog(this.on(opts), this.sql, ref));
  }

  ddl(ref: ObjectRef, opts?: IntrospectOptions): Promise<string> {
    return objectDdl(this.on(opts), this.sql, ref);
  }

  completion(
    scope: { database: string | null; schema: string | null },
    opts?: IntrospectOptions,
  ): Promise<CompletionSchema> {
    return loadCompletion(this.on(opts), this.sql, scope, this.completionCapBytes);
  }

  types(database: string | null, opts?: IntrospectOptions): Promise<DataTypeSpec[]> {
    return listTypes(this.on(opts), this.sql, database);
  }

  estimateCount(ref: ObjectRef, opts?: IntrospectOptions): Promise<number | null> {
    return estimateCount(this.on(opts), this.sql, ref);
  }
}
