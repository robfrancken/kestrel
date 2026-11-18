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

import { completionOf } from './introspect/completion';
import { databasesOf } from './introspect/databases';
import { ddlOf } from './introspect/ddl';
import { objectsOf } from './introspect/objects';
import { catalogOf, count, type Catalog, type CatalogSource } from './introspect/run';
import { tableOf, tablesOf } from './introspect/tables';

// ClickHouse's introspection (spec 02 §7.4, WP 5.5 plan §2.14), from its system tables, through the session's
// stateless catalog reads. Databases, no schemas; a scope or ref without a database means the session's current one.

const ESTIMATE_SQL =
  'SELECT total_rows FROM system.tables WHERE database = {db:String} AND name = {name:String}';

export class ClickhouseIntrospector implements Introspector {
  private readonly catalog: Catalog;

  constructor(private readonly source: CatalogSource) {
    this.catalog = catalogOf(source);
  }

  private database(database: string | null): string {
    return database ?? this.source.state.database;
  }

  databases(opts?: IntrospectOptions): Promise<string[]> {
    return databasesOf(this.catalog, opts);
  }

  schemas(): Promise<SchemaInfo[]> {
    return Promise.resolve([]);
  }

  objects(
    scope: { database: string | null },
    kinds?: ObjectKind[],
    opts?: IntrospectOptions,
  ): Promise<SchemaNode[]> {
    return objectsOf(this.catalog, this.database(scope.database), kinds, opts);
  }

  table(ref: ObjectRef, opts?: IntrospectOptions): Promise<TableStructure> {
    return tableOf(this.catalog, this.database(ref.database), ref.name, opts);
  }

  tables(scope: { database: string | null }, opts?: IntrospectOptions): Promise<TableStructure[]> {
    return tablesOf(this.catalog, this.database(scope.database), null, opts);
  }

  ddl(ref: ObjectRef, opts?: IntrospectOptions): Promise<string> {
    return ddlOf(this.catalog, ref, this.database(ref.database), opts);
  }

  completion(scope: { database: string | null }, opts?: IntrospectOptions): Promise<CompletionSchema> {
    return completionOf(this.catalog, this.database(scope.database), opts);
  }

  types(): Promise<DataTypeSpec[]> {
    return Promise.resolve([]);
  }

  async estimateCount(ref: ObjectRef, opts?: IntrospectOptions): Promise<number | null> {
    const [row] = await this.catalog(ESTIMATE_SQL, { db: this.database(ref.database), name: ref.name }, opts);
    return count(row?.total_rows);
  }
}
