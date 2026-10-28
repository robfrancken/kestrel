import {
  suiteError,
  type CompletionSchema,
  type DataTypeSpec,
  type ObjectKind,
  type ObjectRef,
  type SchemaInfo,
  type SchemaNode,
  type TableStructure,
} from '@suite/contracts';
import type { IntrospectOptions, Introspector } from '@suite/driver-api';

import {
  checkDatabase,
  notFound,
  qualifiedName,
  ref,
  reportingCatalog,
  type Catalog,
} from '#driver-postgres/introspect/catalog';
import { COMPLETION_CAP_BYTES } from '#driver-postgres/introspect/completion';
import { checkFragment } from '#driver-postgres/dialect/quote';
import { REDSHIFT_CATALOG_SQL as SQL } from './introspect/sql';
import {
  buildRedshiftStructure,
  type ColumnRow,
  type ConstraintRow,
  type RelationRow,
} from './introspect/structure';

// The Redshift Introspector (WP 5.6 plan §2.3, Task 5.2): plain-text catalog rows from pg_catalog and SVV views,
// joined here. Databases, schemas, tables, views, materialized views, functions and procedures; no indexes, triggers,
// sequences or user types. DDL comes from SHOW TABLE, SHOW VIEW and SHOW PROCEDURE, which write it runnable.

/** Schemas the explorer marks as the system's: Redshift's own start with `pg_`. */
const isSystemSchema = (name: string): boolean => name === 'information_schema' || name.startsWith('pg_');

/** The internal table Redshift keeps a materialized view's rows in: `mv_tbl__<view>__<n>`. */
const MV_TABLE = /^mv_tbl__(.+)__\d+$/;

interface RelationsRow {
  schema: string;
  name: string;
  relkind: string;
  comment: string | null;
}

interface RoutineRow {
  schema: string;
  name: string;
  type: string;
  signature: string | null;
}

export class RedshiftIntrospector implements Introspector {
  constructor(private readonly catalog: Catalog) {}

  private on(opts?: IntrospectOptions): Catalog {
    return reportingCatalog(this.catalog, opts);
  }

  async databases(opts?: IntrospectOptions): Promise<string[]> {
    return (await this.on(opts).rows<{ name: string }>(SQL.DATABASES)).map((row) => row.name);
  }

  async schemas(database: string | null, opts?: IntrospectOptions): Promise<SchemaInfo[]> {
    checkDatabase(this.catalog, database);
    return (await this.on(opts).rows<{ name: string }>(SQL.SCHEMAS)).map((row) => ({
      name: row.name,
      isSystem: isSystemSchema(row.name),
    }));
  }

  /** The user schemas a scope names: its own, or every one that isn't the system's. */
  private async scopeSchemas(catalog: Catalog, schema: string | null): Promise<string[]> {
    if (schema !== null) return [schema];
    return (await catalog.rows<{ name: string }>(SQL.SCHEMAS))
      .map((row) => row.name)
      .filter((name) => !isSystemSchema(name));
  }

  async objects(
    scope: { database: string | null; schema: string | null },
    kinds?: ObjectKind[],
    opts?: IntrospectOptions,
  ): Promise<SchemaNode[]> {
    checkDatabase(this.catalog, scope.database);
    const catalog = this.on(opts);
    const wanted = (kind: ObjectKind) => !kinds || kinds.includes(kind);
    const nodes: SchemaNode[] = [];
    for (const schema of await this.scopeSchemas(catalog, scope.schema)) {
      const relations: SchemaNode[] = [];
      if (wanted('table') || wanted('view') || wanted('materializedView')) {
        const views = new Set(
          (await catalog.rows<{ name: string }>(SQL.MATVIEWS, [schema])).map((row) => row.name),
        );
        for (const row of await catalog.rows<RelationsRow>(SQL.RELATIONS, [schema])) {
          if (views.has(MV_TABLE.exec(row.name)?.[1] ?? '')) continue;
          const kind: ObjectKind =
            row.relkind === 'r' ? 'table' : views.has(row.name) ? 'materializedView' : 'view';
          if (wanted(kind))
            relations.push({
              ref: ref(this.catalog.database, schema, row.name, kind),
              ...(row.comment === null ? {} : { comment: row.comment }),
            });
        }
      }
      nodes.push(...relations);
      if (wanted('function') || wanted('procedure'))
        for (const row of await catalog.rows<RoutineRow>(SQL.ROUTINES, [schema])) {
          const kind: ObjectKind = /PROCEDURE/i.test(row.type) ? 'procedure' : 'function';
          if (wanted(kind))
            nodes.push({ ref: ref(this.catalog.database, schema, row.name, kind, row.signature ?? '') });
        }
    }
    return nodes;
  }

  private async schemaOf(catalog: Catalog, target: Pick<ObjectRef, 'schema'>): Promise<string> {
    if (target.schema !== null) return target.schema;
    const [scope] = await catalog.rows<{ defaultSchema: string | null }>(SQL.SCOPE);
    return scope?.defaultSchema ?? 'public';
  }

  private async relation(catalog: Catalog, target: ObjectRef): Promise<{ schema: string; row: RelationRow }> {
    checkDatabase(this.catalog, target.database);
    const schema = await this.schemaOf(catalog, target);
    const [row] = await catalog.rows<RelationRow>(SQL.RELATION, [schema, target.name]);
    if (!row) throw notFound(target, 'table or view');
    return { schema, row };
  }

  async table(target: ObjectRef, opts?: IntrospectOptions): Promise<TableStructure> {
    const catalog = this.on(opts);
    const { schema, row } = await this.relation(catalog, target);
    const [columns, constraints] = await Promise.all([
      catalog.rows<ColumnRow>(SQL.COLUMNS, [row.oid]),
      catalog.rows<ConstraintRow>(SQL.CONSTRAINTS, [row.oid]),
    ]);
    const referenced = new Map<string, Map<number, string>>();
    for (const oid of new Set(constraints.flatMap((c) => (c.type === 'f' && c.refOid ? [c.refOid] : []))))
      referenced.set(
        oid,
        new Map(
          (await catalog.rows<{ num: string; name: string }>(SQL.REF_COLUMNS, [oid])).map((c) => [
            Number(c.num),
            c.name,
          ]),
        ),
      );
    const kind: ObjectKind =
      row.relkind === 'r' ? 'table' : target.kind === 'materializedView' ? 'materializedView' : 'view';
    return buildRedshiftStructure(this.catalog.database, schema, target.name, kind, {
      relation: row,
      columns,
      constraints,
      referenced,
    });
  }

  async ddl(target: ObjectRef, opts?: IntrospectOptions): Promise<string> {
    checkDatabase(this.catalog, target.database);
    const catalog = this.on(opts);
    switch (target.kind) {
      case 'schema':
        return `CREATE SCHEMA ${qualifiedName(null, target.name)};`;
      case 'database':
        return `CREATE DATABASE ${qualifiedName(null, target.name)};`;
      case 'table':
      case 'view':
      case 'materializedView':
      case 'procedure': {
        const schema = await this.schemaOf(catalog, target);
        const name = qualifiedName(schema, target.name);
        const what =
          target.kind === 'table'
            ? `TABLE ${name}`
            : target.kind === 'procedure'
              ? `PROCEDURE ${name}(${checkFragment(target.signature ?? '', 'signature')})`
              : `VIEW ${name}`;
        const rows = await catalog.rows<Record<string, unknown>>(`SHOW ${what}`);
        const text = rows.map((r) => Object.values(r)[0]).filter((v): v is string => typeof v === 'string');
        if (text.length === 0) throw notFound(target, target.kind);
        return text.join('\n');
      }
      default:
        throw suiteError(
          'UNSUPPORTED',
          `Amazon Redshift doesn't show the DDL of ${String(target.kind)} objects.`,
        );
    }
  }

  async completion(
    scope: { database: string | null; schema: string | null },
    opts?: IntrospectOptions,
  ): Promise<CompletionSchema> {
    checkDatabase(this.catalog, scope.database);
    const catalog = this.on(opts);
    const defaultSchema = await this.schemaOf(catalog, { schema: scope.schema });
    const schemas = (await catalog.rows<{ name: string }>(SQL.SCHEMAS)).map((row) => row.name);
    const tables: CompletionSchema['tables'] = [];
    const functions: CompletionSchema['functions'] = [];
    for (const node of await this.objects({ database: scope.database, schema: null }, undefined, opts)) {
      if (node.ref.kind === 'function' || node.ref.kind === 'procedure')
        functions.push({
          schema: node.ref.schema,
          name: node.ref.name,
          signature: node.ref.signature ?? null,
        });
      else
        tables.push({
          schema: node.ref.schema,
          name: node.ref.name,
          kind: node.ref.kind,
          columns: node.ref.schema === defaultSchema ? [] : null,
        });
    }
    // Columns for the default schema's tables, up to the cap.
    const own = new Map(tables.filter((t) => t.columns !== null).map((t) => [t.name, t]));
    let truncated = false;
    let bytes = Buffer.byteLength(JSON.stringify({ tables, functions }), 'utf8');
    for (const row of await catalog.rows<{ table: string; name: string; dataType: string }>(
      SQL.COMPLETION_COLUMNS,
      [defaultSchema],
    )) {
      const table = own.get(row.table);
      if (!table?.columns) continue;
      bytes += Buffer.byteLength(row.name + row.dataType, 'utf8') + 30;
      if (bytes > COMPLETION_CAP_BYTES) {
        truncated = true;
        break;
      }
      table.columns.push({ name: row.name, dataType: row.dataType });
    }
    return { defaultSchema, schemas, tables, functions, truncated };
  }

  types(database: string | null): Promise<DataTypeSpec[]> {
    checkDatabase(this.catalog, database);
    return Promise.resolve([]);
  }

  async estimateCount(target: ObjectRef, opts?: IntrospectOptions): Promise<number | null> {
    const { row } = await this.relation(this.on(opts), target);
    const estimate = Number(row.reltuples);
    return row.reltuples !== null && Number.isFinite(estimate) && estimate >= 0 ? Math.round(estimate) : null;
  }
}
