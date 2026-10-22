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
import { reportStatement, type IntrospectOptions, type Introspector } from '@suite/driver-api';
import type { DuckDBValue, Json } from '@duckdb/node-api';

import { quoteIdentifier } from './dialect/quote';
import { commentStatements, enumDdl, statement } from './introspect/ddl';
import {
  COLUMNS,
  CONSTRAINTS,
  ENUMS,
  INDEX_BY_NAME,
  INDEXES,
  SCHEMAS,
  SEQUENCES,
  TABLES,
  VIEWS,
} from './introspect/queries';
import { buildTables, type Row } from './introspect/tables';

// The DuckDB introspector (WP 5.4 plan §2.8): DuckDB's metadata functions, every query reported (SQL-12). A
// connection has one database: its file's name, or `memory`.

type Run = (sql: string, params: DuckDBValue[]) => Promise<Row[]>;
type Scope = { database: string | null; schema: string | null };

const text = (value: Json | undefined): string => (typeof value === 'string' ? value : '');

/** `nextval('name')` in a column default, as DuckDB stores it. */
const NEXTVAL = /\bnextval\('((?:[^']|'')+)'\)/gi;

/** The sequences a table's column defaults call, as [schema, name]: `suite_seq` is in the table's own schema. */
function sequencesCalled(defaults: readonly (string | null)[], schema: string): [string, string][] {
  const found = new Map<string, [string, string]>();
  for (const value of defaults)
    for (const [, called = ''] of (value ?? '').matchAll(NEXTVAL)) {
      const parts = called
        .replaceAll("''", "'")
        .split('.')
        .map((part) => part.replace(/^"(.*)"$/, '$1'));
      const pair: [string, string] = parts.length > 1 ? [parts.at(-2)!, parts.at(-1)!] : [schema, parts[0]!];
      found.set(pair.join('.'), pair);
    }
  return [...found.values()];
}

export class DuckdbIntrospector implements Introspector {
  constructor(private readonly execute: Run) {}

  private query(sql: string, params: DuckDBValue[], opts?: IntrospectOptions): Promise<Row[]> {
    return reportStatement(
      opts,
      sql,
      () => this.execute(sql, params),
      (rows) => rows.length,
    );
  }

  private async database(opts?: IntrospectOptions): Promise<string> {
    const [row] = await this.query('SELECT system.main.current_database() AS name', [], opts);
    return text(row?.['name']);
  }

  async databases(opts?: IntrospectOptions): Promise<string[]> {
    return [await this.database(opts)];
  }

  async schemas(database: string | null, opts?: IntrospectOptions): Promise<SchemaInfo[]> {
    const db = database ?? (await this.database(opts));
    return (await this.query(SCHEMAS, [db], opts)).map((row) => ({
      name: text(row['name']),
      isSystem: false,
    }));
  }

  async objects(scope: Scope, kinds?: ObjectKind[], opts?: IntrospectOptions): Promise<SchemaNode[]> {
    const db = scope.database ?? (await this.database(opts));
    const params = [db, scope.schema, null];
    const wanted = (kind: ObjectKind) => !kinds || kinds.includes(kind);
    const node =
      (kind: ObjectKind) =>
      (row: Row): SchemaNode => {
        const ref: ObjectRef = {
          connectionId: '',
          database: db,
          schema: text(row['schema']),
          name: text(row['name']),
          kind,
        };
        const comment =
          typeof row['comment'] === 'string' && row['comment'] !== '' ? { comment: row['comment'] } : {};
        const rows =
          row['rows'] !== undefined && row['rows'] !== null ? { rowEstimate: Number(row['rows']) } : {};
        return { ref, ...comment, ...rows };
      };
    const lists: [ObjectKind, string][] = [
      ['table', TABLES],
      ['view', VIEWS],
      ['index', INDEXES],
      ['sequence', SEQUENCES],
      ['type', ENUMS],
    ];
    const nodes: SchemaNode[] = [];
    for (const [kind, sql] of lists)
      if (wanted(kind)) nodes.push(...(await this.query(sql, params, opts)).map(node(kind)));
    return nodes;
  }

  /** Every table and view of a scope (`name`: just one), built from one query per catalog. */
  private async structures(
    scope: Scope,
    name: string | null,
    opts?: IntrospectOptions,
  ): Promise<TableStructure[]> {
    const db = scope.database ?? (await this.database(opts));
    const params = [db, scope.schema, name];
    const [tables, views, columns, constraints, indexes, enums] = [
      await this.query(TABLES, params, opts),
      await this.query(VIEWS, params, opts),
      await this.query(COLUMNS, params, opts),
      await this.query(CONSTRAINTS, params, opts),
      await this.query(INDEXES, params, opts),
      await this.query(ENUMS, [db, null, null], opts),
    ];
    const values = new Map<string, string[]>();
    for (const row of enums)
      values.set(text(row['name']), await this.enumValues(text(row['schema']), text(row['name']), opts));
    const relation = (kind: 'table' | 'view') => (row: Row) => ({
      schema: text(row['schema']),
      name: text(row['name']),
      kind,
      comment: typeof row['comment'] === 'string' && row['comment'] !== '' ? row['comment'] : null,
      sql: typeof row['sql'] === 'string' ? row['sql'] : null,
    });
    return buildTables({
      database: db,
      relations: [...tables.map(relation('table')), ...views.map(relation('view'))],
      columns,
      constraints,
      indexes,
      enums: values,
    });
  }

  private async enumValues(schema: string, name: string, opts?: IntrospectOptions): Promise<string[]> {
    const [row] = await this.query(
      `SELECT enum_range(NULL::${quoteIdentifier(schema)}.${quoteIdentifier(name)}) AS "values"`,
      [],
      opts,
    );
    const list = row?.['values'];
    return Array.isArray(list) ? list.map(String) : [];
  }

  tables(scope: Scope, opts?: IntrospectOptions): Promise<TableStructure[]> {
    return this.structures(scope, null, opts);
  }

  async table(ref: ObjectRef, opts?: IntrospectOptions): Promise<TableStructure> {
    const [found] = (
      await this.structures({ database: ref.database, schema: ref.schema }, ref.name, opts)
    ).filter((s) => s.ref.name === ref.name);
    if (!found) throw suiteError('NOT_FOUND', `${ref.name} does not exist`);
    return found;
  }

  async ddl(ref: ObjectRef, opts?: IntrospectOptions): Promise<string> {
    const db = ref.database ?? (await this.database(opts));
    const params = [db, ref.schema, ref.name];
    const one = async (sql: string) => (await this.query(sql, params, opts))[0];
    if (ref.kind === 'table' || ref.kind === 'view') {
      const structure = await this.table(ref, opts);
      const [row] = await this.query(ref.kind === 'view' ? VIEWS : TABLES, params, opts);
      const indexes = ref.kind === 'table' ? await this.query(INDEXES, params, opts) : [];
      // A default that calls nextval() needs its sequence: the DDL creates it when it's missing, so it runs in an
      // empty database too.
      const sequences: string[] = [];
      for (const [schema, name] of sequencesCalled(
        structure.columns.map((c) => c.default),
        ref.schema ?? 'main',
      )) {
        const sql = text((await this.query(SEQUENCES, [db, schema, name], opts))[0]?.['sql']);
        if (sql !== '')
          sequences.push(
            statement(sql.replace(/^\s*CREATE\s+SEQUENCE\s+/i, 'CREATE SEQUENCE IF NOT EXISTS ')),
          );
      }
      return [
        ...sequences,
        statement(text(row?.['sql'])),
        ...indexes.map((index) => statement(text(index['sql']))),
        ...commentStatements(
          ref.kind === 'view' ? 'VIEW' : 'TABLE',
          ref.schema ?? 'main',
          ref.name,
          structure.comment,
          structure.columns,
        ),
      ].join('\n');
    }
    if (ref.kind === 'index') return statement(text((await one(INDEX_BY_NAME))?.['sql']));
    if (ref.kind === 'sequence') return statement(text((await one(SEQUENCES))?.['sql']));
    if (ref.kind === 'type')
      return enumDdl(
        ref.schema ?? 'main',
        ref.name,
        await this.enumValues(ref.schema ?? 'main', ref.name, opts),
      );
    throw suiteError('UNSUPPORTED', `DuckDB has no ${ref.kind} objects`);
  }

  async completion(scope: Scope, opts?: IntrospectOptions): Promise<CompletionSchema> {
    const schema = scope.schema ?? 'main';
    const structures = await this.structures({ database: scope.database, schema }, null, opts);
    return {
      defaultSchema: schema,
      schemas: (await this.schemas(scope.database, opts)).map((s) => s.name),
      tables: structures.map((s) => ({
        schema: s.ref.schema,
        name: s.ref.name,
        kind: s.ref.kind,
        columns: s.columns.map((c) => ({ name: c.name, dataType: c.dataType })),
      })),
      functions: [],
      truncated: false,
    };
  }

  async types(database: string | null, opts?: IntrospectOptions): Promise<DataTypeSpec[]> {
    const db = database ?? (await this.database(opts));
    return (await this.query(ENUMS, [db, null, null], opts)).map((row) => ({
      name: text(row['name']),
      category: 'enum',
      params: 'none',
      userDefined: true,
    }));
  }

  async estimateCount(ref: ObjectRef, opts?: IntrospectOptions): Promise<number | null> {
    if (ref.kind !== 'table') return null;
    const db = ref.database ?? (await this.database(opts));
    const [row] = await this.query(TABLES, [db, ref.schema, ref.name], opts);
    return row?.['rows'] === undefined || row['rows'] === null ? null : Number(row['rows']);
  }
}
