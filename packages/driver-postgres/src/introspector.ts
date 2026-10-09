import type {
  CompletionSchema,
  DataTypeSpec,
  ObjectKind,
  ObjectRef,
  SchemaInfo,
  SchemaNode,
  TableStructure,
} from '@suite/contracts';
import type { Introspector } from '@suite/driver-api';

import type { Catalog } from './introspect/catalog';
import { COMPLETION_CAP_BYTES, loadCompletion } from './introspect/completion';
import { listDatabases, listSchemas } from './introspect/databases';
import { objectDdl } from './introspect/ddl';
import { listObjects } from './introspect/objects';
import { buildStructure, loadTableCatalog } from './introspect/table';
import { estimateCount, listTypes } from './introspect/types';

// The Postgres Introspector (spec 02 §7.4, WP 1.1 item 7): set-based pg_catalog queries, never information_schema.

export class PostgresIntrospector implements Introspector {
  constructor(
    private readonly catalog: Catalog,
    private readonly completionCapBytes = COMPLETION_CAP_BYTES,
  ) {}

  databases(): Promise<string[]> {
    return listDatabases(this.catalog);
  }

  schemas(database: string | null): Promise<SchemaInfo[]> {
    return listSchemas(this.catalog, database);
  }

  objects(
    scope: { database: string | null; schema: string | null },
    kinds?: ObjectKind[],
  ): Promise<SchemaNode[]> {
    return listObjects(this.catalog, scope, kinds);
  }

  async table(ref: ObjectRef): Promise<TableStructure> {
    return buildStructure(this.catalog.database, await loadTableCatalog(this.catalog, ref));
  }

  ddl(ref: ObjectRef): Promise<string> {
    return objectDdl(this.catalog, ref);
  }

  completion(scope: { database: string | null; schema: string | null }): Promise<CompletionSchema> {
    return loadCompletion(this.catalog, scope, this.completionCapBytes);
  }

  types(database: string | null): Promise<DataTypeSpec[]> {
    return listTypes(this.catalog, database);
  }

  estimateCount(ref: ObjectRef): Promise<number | null> {
    return estimateCount(this.catalog, ref);
  }
}
