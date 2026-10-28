import {
  suiteError,
  type CellValue,
  type CompletionSchema,
  type DataTypeSpec,
  type ObjectKind,
  type ObjectRef,
  type SchemaInfo,
  type SchemaNode,
  type TableStructure,
} from '@suite/contracts';
import {
  reportStatement,
  type IntrospectOptions,
  type Introspector,
  type ServerInfo,
} from '@suite/driver-api';

import { qualify, quoteIdentifier } from './dialect/quote';
import { number, text, textOrNull, type Row, type Run } from './introspect/catalog';
import { moduleDdl, tableDdl } from './introspect/ddl';
import { readTables } from './introspect/tables';

// The SQL Server introspector (WP 5.3 plan §2.13): the sys catalog views, every value bound, every query reported
// (SQL-12). A database other than the session's is read through three-part names (`[db].sys.objects`); Azure SQL
// Database can't, so there the core opens a session per database and another one is refused.

type Scope = { database: string | null; schema: string | null };

/** sys.objects types by the kind the explorer lists. */
const OBJECT_TYPES: Partial<Record<ObjectKind, string[]>> = {
  table: ['U'],
  view: ['V'],
  procedure: ['P', 'PC'],
  function: ['FN', 'IF', 'TF', 'FS', 'FT'],
  sequence: ['SO'],
};
const KIND_OF_TYPE = new Map(
  Object.entries(OBJECT_TYPES).flatMap(([kind, types]) => types.map((type) => [type, kind as ObjectKind])),
);
/** Leaves out guest (2), INFORMATION_SCHEMA (3) and sys (4), and the fixed database roles' schemas (from 16384). */
const HIDDEN_SCHEMAS = 's.schema_id NOT IN (2, 3, 4) AND s.schema_id < 16384';

const CATEGORIES: Record<string, DataTypeSpec['category']> = {
  bit: 'boolean',
  uniqueidentifier: 'uuid',
  date: 'datetime',
  time: 'datetime',
  datetime: 'datetime',
  datetime2: 'datetime',
  datetimeoffset: 'datetime',
  smalldatetime: 'datetime',
  binary: 'binary',
  varbinary: 'binary',
  image: 'binary',
  char: 'text',
  varchar: 'text',
  nchar: 'text',
  nvarchar: 'text',
  text: 'text',
  ntext: 'text',
};
const categoryOf = (base: string): DataTypeSpec['category'] =>
  CATEGORIES[base] ?? (/int|decimal|numeric|money|float|real/.test(base) ? 'numeric' : 'other');

export class SqlserverIntrospector implements Introspector {
  constructor(
    private readonly execute: Run,
    private readonly server: ServerInfo,
  ) {}

  private query(sql: string, params: readonly CellValue[], opts?: IntrospectOptions): Promise<Row[]> {
    return reportStatement(
      opts,
      sql,
      () => this.execute(sql, params),
      (rows) => rows.length,
    );
  }

  /** The catalog to read: `sys.` for the session's database, `[db].sys.` for another. */
  private async catalog(database: string | null, opts?: IntrospectOptions): Promise<string> {
    if (database === null) return 'sys.';
    if (this.server.flavor !== 'azure-sql') return `${quoteIdentifier(database)}.sys.`;
    const [row] = await this.query('SELECT DB_NAME() AS name', [], opts);
    if (text(row?.['name']) === database) return 'sys.';
    throw suiteError(
      'UNSUPPORTED',
      `Azure SQL Database reads one database per session, and this one isn't ${database}.`,
      {
        hint: 'Open the database on its own connection.',
      },
    );
  }

  async databases(opts?: IntrospectOptions): Promise<string[]> {
    const rows = await this.query(
      "SELECT name FROM sys.databases WHERE HAS_DBACCESS(name) = 1 AND state_desc = 'ONLINE' ORDER BY name",
      [],
      opts,
    );
    return rows.map((row) => text(row['name']));
  }

  async schemas(database: string | null, opts?: IntrospectOptions): Promise<SchemaInfo[]> {
    const c = await this.catalog(database, opts);
    const rows = await this.query(
      `SELECT s.name FROM ${c}schemas s WHERE ${HIDDEN_SCHEMAS} ORDER BY s.name`,
      [],
      opts,
    );
    return rows.map((row) => ({ name: text(row['name']), isSystem: false }));
  }

  async objects(scope: Scope, kinds?: ObjectKind[], opts?: IntrospectOptions): Promise<SchemaNode[]> {
    const c = await this.catalog(scope.database, opts);
    const wanted = (kind: ObjectKind) => kinds === undefined || kinds.includes(kind);
    const schemaFilter = scope.schema === null ? '' : ' AND s.name = ?';
    const params: CellValue[] = scope.schema === null ? [] : [scope.schema];
    const ref = (schema: string, name: string, kind: ObjectKind): ObjectRef => ({
      connectionId: '',
      database: scope.database,
      schema,
      name,
      kind,
    });
    const nodes: SchemaNode[] = [];
    const types = Object.entries(OBJECT_TYPES)
      .filter(([kind]) => wanted(kind as ObjectKind))
      .flatMap(([, codes]) => codes);
    if (types.length > 0) {
      const rows = await this.query(
        `SELECT s.name AS schema_name, o.name, o.type, ep.value AS comment FROM ${c}objects o` +
          ` JOIN ${c}schemas s ON s.schema_id = o.schema_id` +
          ` LEFT JOIN ${c}extended_properties ep ON ep.class = 1 AND ep.major_id = o.object_id AND ep.minor_id = 0 AND ep.name = N'MS_Description'` +
          ` WHERE o.is_ms_shipped = 0 AND o.type IN (${types.map((type) => `'${type}'`).join(', ')})${schemaFilter}` +
          ' ORDER BY s.name, o.name',
        params,
        opts,
      );
      for (const row of rows) {
        const kind = KIND_OF_TYPE.get(text(row['type']).trim()) ?? 'table';
        const comment = textOrNull(row['comment']);
        nodes.push({
          ref: ref(text(row['schema_name']), text(row['name']), kind),
          ...(comment ? { comment } : {}),
        });
      }
    }
    if (wanted('trigger')) {
      const rows = await this.query(
        `SELECT s.name AS schema_name, tr.name, p.name AS parent FROM ${c}triggers tr JOIN ${c}objects p ON p.object_id = tr.parent_id` +
          ` JOIN ${c}schemas s ON s.schema_id = p.schema_id WHERE tr.is_ms_shipped = 0${schemaFilter} ORDER BY s.name, tr.name`,
        params,
        opts,
      );
      for (const row of rows)
        nodes.push({
          ref: ref(text(row['schema_name']), text(row['name']), 'trigger'),
          parentName: text(row['parent']),
        });
    }
    if (wanted('type')) {
      const rows = await this.query(
        `SELECT s.name AS schema_name, t.name FROM ${c}types t JOIN ${c}schemas s ON s.schema_id = t.schema_id` +
          ` WHERE t.is_user_defined = 1${schemaFilter} ORDER BY s.name, t.name`,
        params,
        opts,
      );
      for (const row of rows) nodes.push({ ref: ref(text(row['schema_name']), text(row['name']), 'type') });
    }
    if (wanted('index')) {
      const rows = await this.query(
        `SELECT s.name AS schema_name, i.name, o.name AS parent FROM ${c}indexes i JOIN ${c}objects o ON o.object_id = i.object_id` +
          ` JOIN ${c}schemas s ON s.schema_id = o.schema_id WHERE o.is_ms_shipped = 0 AND o.type = 'U' AND i.name IS NOT NULL` +
          ` AND i.is_primary_key = 0${schemaFilter} ORDER BY s.name, o.name, i.name`,
        params,
        opts,
      );
      for (const row of rows)
        nodes.push({
          ref: ref(text(row['schema_name']), text(row['name']), 'index'),
          parentName: text(row['parent']),
        });
    }
    return nodes;
  }

  async table(ref: ObjectRef, opts?: IntrospectOptions): Promise<TableStructure> {
    const c = await this.catalog(ref.database, opts);
    const query = (sql: string, params: readonly CellValue[]) => this.query(sql, params, opts);
    const [structure] = await readTables(query, c, ref.database, { schema: ref.schema, name: ref.name });
    if (!structure) throw suiteError('NOT_FOUND', `There is no table or view ${ref.name}.`);
    return structure;
  }

  async tables(scope: Scope, opts?: IntrospectOptions): Promise<TableStructure[]> {
    const c = await this.catalog(scope.database, opts);
    const query = (sql: string, params: readonly CellValue[]) => this.query(sql, params, opts);
    return readTables(query, c, scope.database, { schema: scope.schema });
  }

  async ddl(ref: ObjectRef, opts?: IntrospectOptions): Promise<string> {
    if (ref.kind === 'table') return tableDdl(await this.table(ref, opts));
    const c = await this.catalog(ref.database, opts);
    if (
      ref.kind === 'view' ||
      ref.kind === 'procedure' ||
      ref.kind === 'function' ||
      ref.kind === 'trigger'
    ) {
      const [row] = await this.query(
        `SELECT sm.definition FROM ${c}sql_modules sm JOIN ${c}objects o ON o.object_id = sm.object_id` +
          ` JOIN ${c}schemas s ON s.schema_id = o.schema_id WHERE s.name = ? AND o.name = ?`,
        [ref.schema ?? 'dbo', ref.name],
        opts,
      );
      if (!row) throw suiteError('NOT_FOUND', `There is no ${ref.kind} ${ref.name}.`);
      return moduleDdl(textOrNull(row['definition']));
    }
    throw suiteError('UNSUPPORTED', `SQL Server's DDL isn't written for a ${ref.kind} yet.`);
  }

  async completion(scope: Scope, opts?: IntrospectOptions): Promise<CompletionSchema> {
    const c = await this.catalog(scope.database, opts);
    const schemaFilter = scope.schema === null ? '' : ' AND s.name = ?';
    const rows = await this.query(
      `SELECT s.name AS schema_name, o.name, o.type, col.name AS column_name, t.name AS type_name FROM ${c}objects o` +
        ` JOIN ${c}schemas s ON s.schema_id = o.schema_id LEFT JOIN ${c}columns col ON col.object_id = o.object_id AND o.type IN ('U', 'V')` +
        ` LEFT JOIN ${c}types t ON t.user_type_id = col.user_type_id` +
        ` WHERE o.is_ms_shipped = 0 AND o.type IN ('U', 'V', 'P', 'FN', 'IF', 'TF')${schemaFilter}` +
        ' ORDER BY s.name, o.name, col.column_id',
      scope.schema === null ? [] : [scope.schema],
      opts,
    );
    const tables = new Map<string, CompletionSchema['tables'][number]>();
    const functions: CompletionSchema['functions'] = [];
    const schemas = new Set<string>();
    for (const row of rows) {
      const schema = text(row['schema_name']);
      const name = text(row['name']);
      const kind = KIND_OF_TYPE.get(text(row['type']).trim()) ?? 'table';
      schemas.add(schema);
      if (kind !== 'table' && kind !== 'view') {
        functions.push({ schema, name, signature: null });
        continue;
      }
      const key = `${schema}.${name}`;
      const table = tables.get(key) ?? { schema, name, kind, columns: [] };
      const column = textOrNull(row['column_name']);
      if (column !== null) table.columns?.push({ name: column, dataType: text(row['type_name']) });
      tables.set(key, table);
    }
    const [current] = await this.query('SELECT SCHEMA_NAME() AS name', [], opts);
    return {
      defaultSchema: textOrNull(current?.['name']),
      schemas: [...schemas],
      tables: [...tables.values()],
      functions,
      truncated: false,
    };
  }

  async types(database: string | null, opts?: IntrospectOptions): Promise<DataTypeSpec[]> {
    const c = await this.catalog(database, opts);
    const rows = await this.query(
      `SELECT s.name AS schema_name, t.name, bt.name AS base_type FROM ${c}types t JOIN ${c}schemas s ON s.schema_id = t.schema_id` +
        ` LEFT JOIN ${c}types bt ON bt.user_type_id = t.system_type_id WHERE t.is_user_defined = 1 ORDER BY s.name, t.name`,
      [],
      opts,
    );
    return rows.map((row) => ({
      // As a column's dataType: the picker writes it into SQL (tables.ts declaredType).
      name: qualify({ database: null, schema: text(row['schema_name']), name: text(row['name']) }),
      category: categoryOf(text(row['base_type'])),
      params: 'none',
      userDefined: true,
    }));
  }

  async estimateCount(ref: ObjectRef, opts?: IntrospectOptions): Promise<number | null> {
    const c = await this.catalog(ref.database, opts);
    const [row] = await this.query(
      `SELECT SUM(p.rows) AS estimate FROM ${c}partitions p JOIN ${c}objects o ON o.object_id = p.object_id` +
        ` JOIN ${c}schemas s ON s.schema_id = o.schema_id WHERE s.name = ? AND o.name = ? AND p.index_id IN (0, 1)`,
      [ref.schema ?? 'dbo', ref.name],
      opts,
    );
    return number(row?.['estimate']);
  }
}
