import type {
  CheckDef,
  ColumnDef,
  ForeignKeyDef,
  IndexDef,
  ObjectRef,
  TableStructure,
  UniqueDef,
} from '@suite/contracts';
import type { Json } from '@duckdb/node-api';

// TableStructures from the rows of introspect/queries.ts (WP 5.4 plan §2.8): one pass over a scope's columns,
// constraints and indexes, so `tables()` and `table()` share it.

export type Row = Record<string, Json>;

const text = (value: Json | undefined): string | null => (typeof value === 'string' ? value : null);
const num = (value: Json | undefined): number | null =>
  typeof value === 'number' ? value : typeof value === 'string' && value !== '' ? Number(value) : null;
const names = (value: Json | undefined): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
const keyOf = (schema: Json | undefined, table: Json | undefined) => `${text(schema)}\u0000${text(table)}`;

/** An index's columns from DuckDB's `expressions` (`[customer_id, placed]`, or a JSON list of the same). */
export function indexColumns(expressions: Json | undefined): IndexDef['columns'] {
  const items = Array.isArray(expressions)
    ? expressions.map(String)
    : (text(expressions) ?? '')
        .replace(/^\[|\]$/g, '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== '');
  return items.map((item) => {
    const bare =
      /^"((?:[^"]|"")*)"$/.exec(item)?.[1]?.replaceAll('""', '"') ?? (/^\w+$/.test(item) ? item : null);
    return bare === null
      ? { name: null, expression: item, order: null }
      : { name: bare, expression: null, order: null };
  });
}

export interface ScopeRows {
  database: string;
  relations: {
    schema: string;
    name: string;
    kind: 'table' | 'view';
    comment: string | null;
    sql: string | null;
  }[];
  columns: Row[];
  constraints: Row[];
  indexes: Row[];
  /** Enum values by type name, for enum columns. */
  enums: Map<string, string[]>;
}

const decimal = (dataType: string) => /^(DECIMAL|NUMERIC)\b/i.test(dataType);

/** An enum column's values: DuckDB writes its type as `ENUM('a', 'b''c')`; a named type is looked up. */
function enumValuesOf(dataType: string, named: Map<string, string[]>): string[] | null {
  if (!/^ENUM\(/i.test(dataType)) return named.get(dataType) ?? null;
  return [...dataType.matchAll(/'((?:[^']|'')*)'/g)].map((m) => (m[1] ?? '').replaceAll("''", "'"));
}

export function buildTables(rows: ScopeRows): TableStructure[] {
  const byTable = <T>(list: Row[], make: (row: Row) => T) => {
    const map = new Map<string, T[]>();
    for (const row of list) {
      const key = keyOf(row['schema'], row['table']);
      map.set(key, [...(map.get(key) ?? []), make(row)]);
    }
    return map;
  };
  const columns = byTable(rows.columns, (row) => row);
  const constraints = byTable(rows.constraints, (row) => row);
  const indexes = byTable(rows.indexes, (row) => row);
  const referencedBy = new Map<string, TableStructure['referencedBy']>();
  for (const row of rows.constraints) {
    if (text(row['type']) !== 'FOREIGN KEY') continue;
    const target = keyOf(row['schema'], row['referencedTable']);
    referencedBy.set(target, [
      ...(referencedBy.get(target) ?? []),
      {
        schema: text(row['schema']),
        table: text(row['table']) ?? '',
        name: text(row['name']) ?? '',
        columns: names(row['columns']),
      },
    ]);
  }

  return rows.relations.map((relation) => {
    const key = `${relation.schema}\u0000${relation.name}`;
    const own = constraints.get(key) ?? [];
    const ofType = (type: string) => own.filter((row) => text(row['type']) === type);
    const primaryKey = ofType('PRIMARY KEY')[0];
    const pk = primaryKey ? names(primaryKey['columns']) : null;
    const foreignKeys: ForeignKeyDef[] = ofType('FOREIGN KEY').map((row) => ({
      name: text(row['name']) ?? '',
      columns: names(row['columns']),
      referencedSchema: relation.schema,
      referencedTable: text(row['referencedTable']) ?? '',
      referencedColumns: names(row['referencedColumns']),
      onUpdate: 'noAction',
      onDelete: 'noAction',
    }));
    const uniques: UniqueDef[] = ofType('UNIQUE').map((row) => ({
      name: text(row['name']) ?? '',
      columns: names(row['columns']),
    }));
    const checks: CheckDef[] = ofType('CHECK').map((row) => ({
      name: text(row['name']) ?? '',
      expression: text(row['text']) ?? '',
    }));
    const ref: ObjectRef = {
      connectionId: '',
      database: rows.database,
      schema: relation.schema,
      name: relation.name,
      kind: relation.kind,
    };
    return {
      ref,
      columns: (columns.get(key) ?? []).map((row): ColumnDef => {
        const name = text(row['name']) ?? '';
        const dataType = text(row['dataType']) ?? '';
        const fk = foreignKeys.find((f) => f.columns.length === 1 && f.columns[0] === name);
        const fallback = text(row['default']);
        return {
          name,
          ordinal: num(row['ordinal']) ?? 0,
          dataType,
          baseType: dataType.replace(/\(.*$/, '').toLowerCase(),
          length: num(row['length']),
          precision: decimal(dataType) ? num(row['precision']) : null,
          scale: decimal(dataType) ? num(row['scale']) : null,
          nullable: row['nullable'] === true,
          default: fallback,
          autoIncrement: fallback !== null && /^nextval\(/i.test(fallback),
          identity: null,
          generated: null,
          comment: text(row['comment']),
          collation: null,
          enumValues: enumValuesOf(dataType, rows.enums),
          isPrimaryKey: pk?.includes(name) ?? false,
          foreignKey: fk
            ? {
                schema: fk.referencedSchema,
                table: fk.referencedTable,
                column: fk.referencedColumns[0] ?? '',
              }
            : null,
        };
      }),
      primaryKey: pk,
      indexes: (indexes.get(key) ?? []).map((row): IndexDef => ({
        name: text(row['name']) ?? '',
        columns: indexColumns(row['expressions']),
        unique: row['unique'] === true,
        primary: false,
        method: null,
        where: null,
      })),
      foreignKeys,
      referencedBy: referencedBy.get(key) ?? [],
      checks,
      uniques,
      triggers: [],
      comment: relation.comment,
      info: {},
      definition: relation.kind === 'view' ? relation.sql : null,
    };
  });
}
