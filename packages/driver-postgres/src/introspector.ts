import type {
  CompletionSchema,
  DataTypeSpec,
  ObjectKind,
  ObjectRef,
  SchemaInfo,
  SchemaNode,
  TableStructure,
} from '@suite/contracts';
import { reportStatement, type IntrospectOptions, type Introspector } from '@suite/driver-api';

import type { Catalog } from './introspect/catalog';
import { COMPLETION_CAP_BYTES, loadCompletion } from './introspect/completion';
import { listDatabases, listSchemas } from './introspect/databases';
import { objectDdl } from './introspect/ddl';
import { listObjects } from './introspect/objects';
import { buildStructure, loadTableCatalog } from './introspect/table';
import { estimateCount, listTypes } from './introspect/types';

// The Postgres Introspector (spec 02 §7.4, WP 1.1 item 7): set-based pg_catalog queries, never information_schema.
// Each query is reported to `opts.onStatement` for the console log (SQL-12), as written: without its `asJson` wrapper.

export class PostgresIntrospector implements Introspector {
  constructor(
    private readonly catalog: Catalog,
    private readonly completionCapBytes = COMPLETION_CAP_BYTES,
  ) {}

  /** The catalog, reporting each query to `opts.onStatement` when there is one. */
  private on(opts?: IntrospectOptions): Catalog {
    if (!opts?.onStatement) return this.catalog;
    const { catalog } = this;
    return {
      ...catalog,
      rows: <T>(sql: string, params?: unknown[]) =>
        reportStatement(
          opts,
          sql,
          () => catalog.rows<T>(sql, params),
          (rows) => rows.length,
        ),
    };
  }

  databases(opts?: IntrospectOptions): Promise<string[]> {
    return listDatabases(this.on(opts));
  }

  schemas(database: string | null, opts?: IntrospectOptions): Promise<SchemaInfo[]> {
    return listSchemas(this.on(opts), database);
  }

  objects(
    scope: { database: string | null; schema: string | null },
    kinds?: ObjectKind[],
    opts?: IntrospectOptions,
  ): Promise<SchemaNode[]> {
    return listObjects(this.on(opts), scope, kinds);
  }

  async table(ref: ObjectRef, opts?: IntrospectOptions): Promise<TableStructure> {
    return buildStructure(this.catalog.database, await loadTableCatalog(this.on(opts), ref));
  }

  ddl(ref: ObjectRef, opts?: IntrospectOptions): Promise<string> {
    return objectDdl(this.on(opts), ref);
  }

  completion(
    scope: { database: string | null; schema: string | null },
    opts?: IntrospectOptions,
  ): Promise<CompletionSchema> {
    return loadCompletion(this.on(opts), scope, this.completionCapBytes);
  }

  types(database: string | null, opts?: IntrospectOptions): Promise<DataTypeSpec[]> {
    return listTypes(this.on(opts), database);
  }

  estimateCount(ref: ObjectRef, opts?: IntrospectOptions): Promise<number | null> {
    return estimateCount(this.on(opts), ref);
  }
}
