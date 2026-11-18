import type {
  ColumnDef,
  FkAction,
  ForeignKeyDef,
  IndexDef,
  ObjectRef,
  TableStructure,
  TriggerDef,
} from '@suite/contracts';

import { checkDatabase, notFound, ref, relationKind, type Catalog } from './catalog';
import { tablesSql, type CatalogSql } from './sql';

// `table()` (WP 1.1 item 7): one query finds the relation, one more fetches everything else as JSON. The catalog
// rows are kept as they are (TableCatalog) because ddl.ts assembles CREATE TABLE from the same rows.

export interface RelationFacts {
  oid: string;
  schema: string;
  name: string;
  relkind: string;
  isPartition: boolean;
  /** `p` permanent, `u` unlogged, `t` temporary. */
  persistence: string;
  owner: string;
  tablespace: string | null;
  comment: string | null;
  reltuples: number;
  partitionKey: string | null;
  partitionBound: string | null;
  parentSchema: string | null;
  parentName: string | null;
  /** Including indexes and TOAST; for a partitioned table, the sum over its partitions. */
  totalBytes: string | null;
  /** Views and materialized views, from `pg_get_viewdef`. */
  definition: string | null;
  /** `reloptions`, e.g. `fillfactor=70`. */
  options: string[] | null;
  foreignServer: string | null;
  foreignOptions: string[] | null;
}

export interface ColumnRow {
  num: number;
  name: string;
  /** `format_type` output, e.g. `character varying(100)`. */
  dataType: string;
  typname: string;
  /** Arrays: the element's `typname`. */
  elementType: string | null;
  typmod: number;
  notNull: boolean;
  /** `pg_get_expr` of the default, or of the generation expression for generated columns. */
  default: string | null;
  /** `a` always, `d` by default, `` none. */
  identity: string;
  /** `s` stored, `v` virtual, `` none. */
  generated: string;
  collation: string | null;
  /** The collation as SQL: quoted, schema-qualified outside pg_catalog. */
  collationSql: string | null;
  comment: string | null;
  enumValues: string[] | null;
}

export interface ConstraintRow {
  name: string;
  /** `p`, `u`, `f`, `c` or `x`. */
  type: string;
  /** `pg_get_constraintdef`. */
  definition: string;
  /** Checks: the bare expression. */
  expression: string | null;
  columns: string[];
  refSchema: string | null;
  refTable: string | null;
  refColumns: string[];
  onUpdate: string;
  onDelete: string;
  /** Comes from a parent table (partitions, inheritance): not part of this table's own DDL. */
  inherited: boolean;
}

export interface IndexRow {
  name: string;
  unique: boolean;
  primary: boolean;
  method: string;
  where: string | null;
  /** `pg_get_indexdef`. */
  definition: string;
  /** The access method has a sort order (btree). */
  ordered: boolean;
  columns: { name: string | null; expression: string | null; desc: boolean }[];
  /** Backs a primary key, unique or exclusion constraint. */
  constraint: boolean;
  inherited: boolean;
}

export interface TriggerRow {
  name: string;
  /** `pg_trigger.tgtype` bits. */
  type: number;
  definition: string;
  enabled: boolean;
  inherited: boolean;
}

export interface ReferenceRow {
  schema: string;
  table: string;
  name: string;
  columns: string[];
}

/** A sequence owned by a column (`serial`, or `OWNED BY`), with its parameters as text. */
export interface SequenceRow {
  column: string | null;
  schema: string;
  name: string;
  type: string;
  start: string;
  increment: string;
  min: string;
  max: string;
  cache: string;
  cycle: boolean;
}

export interface TableCatalog {
  relation: RelationFacts;
  columns: ColumnRow[];
  constraints: ConstraintRow[];
  indexes: IndexRow[];
  triggers: TriggerRow[];
  referencedBy: ReferenceRow[];
  sequences: SequenceRow[];
}

export async function findRelation(
  catalog: Catalog,
  sql: CatalogSql,
  target: Pick<ObjectRef, 'database' | 'schema' | 'name'>,
): Promise<RelationFacts> {
  checkDatabase(catalog, target.database);
  const [relation] = await catalog.rows<RelationFacts>(sql.RELATION, [target.schema, target.name]);
  if (!relation) throw notFound(target, 'table or view');
  return relation;
}

export async function loadTableCatalog(
  catalog: Catalog,
  sql: CatalogSql,
  target: Pick<ObjectRef, 'database' | 'schema' | 'name'>,
): Promise<TableCatalog> {
  const relation = await findRelation(catalog, sql, target);
  const params = [relation.oid];
  const [columns, constraints, indexes, triggers, referencedBy, sequences] = await Promise.all([
    catalog.rows<ColumnRow>(sql.COLUMNS, params),
    catalog.rows<ConstraintRow>(sql.CONSTRAINTS, params),
    catalog.rows<IndexRow>(sql.INDEXES, params),
    catalog.rows<TriggerRow>(sql.TABLE_TRIGGERS, params),
    catalog.rows<ReferenceRow>(sql.REFERENCED_BY, params),
    catalog.rows<SequenceRow>(sql.SEQUENCES, params),
  ]);
  return { relation, columns, constraints, indexes, triggers, referencedBy, sequences };
}

/** A bulk query's row: one relation's row, naming the relation's oid in `rel`. */
type Related<T> = T & { rel: string };

/** Rows grouped by their relation, without `rel`, in their order. */
function byRelation<T>(rows: Related<T>[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const { rel, ...row } of rows) {
    const list = out.get(rel) ?? [];
    list.push(row as T);
    out.set(rel, list);
  }
  return out;
}

/**
 * The catalogs of every table, view and materialized view in `scope` (WP 5.12), in seven queries however many there
 * are: the relations, then `loadTableCatalog`'s six for all of them at once.
 */
export async function loadScopeCatalogs(
  catalog: Catalog,
  sql: CatalogSql,
  scope: { database: string | null; schema: string | null },
): Promise<TableCatalog[]> {
  checkDatabase(catalog, scope.database);
  const bulk = tablesSql(sql);
  const relations = await catalog.rows<RelationFacts>(bulk.RELATIONS, [scope.schema]);
  if (relations.length === 0) return [];
  const params = [relations.map((r) => r.oid)];
  const [columns, constraints, indexes, triggers, referencedBy, sequences] = await Promise.all([
    catalog.rows<Related<ColumnRow>>(bulk.COLUMNS, params).then(byRelation),
    catalog.rows<Related<ConstraintRow>>(bulk.CONSTRAINTS, params).then(byRelation),
    catalog.rows<Related<IndexRow>>(bulk.INDEXES, params).then(byRelation),
    catalog.rows<Related<TriggerRow>>(bulk.TABLE_TRIGGERS, params).then(byRelation),
    catalog.rows<Related<ReferenceRow>>(bulk.REFERENCED_BY, params).then(byRelation),
    catalog.rows<Related<SequenceRow>>(bulk.SEQUENCES, params).then(byRelation),
  ]);
  return relations.map((relation) => ({
    relation,
    columns: columns.get(relation.oid) ?? [],
    constraints: constraints.get(relation.oid) ?? [],
    indexes: indexes.get(relation.oid) ?? [],
    triggers: triggers.get(relation.oid) ?? [],
    referencedBy: referencedBy.get(relation.oid) ?? [],
    sequences: sequences.get(relation.oid) ?? [],
  }));
}

const FK_ACTIONS: Record<string, FkAction> = {
  a: 'noAction',
  r: 'restrict',
  c: 'cascade',
  n: 'setNull',
  d: 'setDefault',
};

const PERSISTENCE: Record<string, string> = { p: 'permanent', u: 'unlogged', t: 'temporary' };

/** Length, precision and scale from `atttypmod`, the way `format_type` reads it. */
export function typeModifiers(
  type: string,
  typmod: number,
): Pick<ColumnDef, 'length' | 'precision' | 'scale'> {
  const none = { length: null, precision: null, scale: null };
  if (typmod < 0) return none;
  switch (type) {
    case 'varchar':
    case 'bpchar':
      return typmod >= 4 ? { ...none, length: typmod - 4 } : none;
    case 'bit':
    case 'varbit':
      return { ...none, length: typmod };
    case 'numeric': {
      if (typmod < 4) return none;
      const value = typmod - 4;
      // Postgres 15 allows a negative scale, stored as an 11-bit two's complement number.
      return { length: null, precision: (value >> 16) & 0xffff, scale: ((value & 0x7ff) ^ 1024) - 1024 };
    }
    case 'time':
    case 'timetz':
    case 'timestamp':
    case 'timestamptz':
      return { ...none, precision: typmod };
    default:
      return none;
  }
}

const TRIGGER_ROW = 1;
const TRIGGER_BEFORE = 2;
const TRIGGER_INSTEAD = 64;
const TRIGGER_EVENTS: [bit: number, event: string][] = [
  [4, 'INSERT'],
  [16, 'UPDATE'],
  [8, 'DELETE'],
  [32, 'TRUNCATE'],
];

export function triggerTiming(type: number): { timing: string; events: string[]; forEachRow: boolean } {
  const timing = type & TRIGGER_INSTEAD ? 'INSTEAD OF' : type & TRIGGER_BEFORE ? 'BEFORE' : 'AFTER';
  const events = TRIGGER_EVENTS.filter(([bit]) => (type & bit) !== 0).map(([, event]) => event);
  return { timing, events, forEachRow: (type & TRIGGER_ROW) !== 0 };
}

function columnDef(
  row: ColumnRow,
  primaryKey: Set<string>,
  foreignKeys: ForeignKeyDef[],
  sequences: SequenceRow[],
): ColumnDef {
  const generated = row.generated === 's' || row.generated === 'v';
  const fk = foreignKeys.find((f) => f.columns.length === 1 && f.columns[0] === row.name);
  const referenced = fk?.referencedColumns[0];
  return {
    name: row.name,
    ordinal: row.num,
    dataType: row.dataType,
    baseType: row.elementType !== null ? `${row.elementType}[]` : row.typname,
    ...typeModifiers(row.elementType ?? row.typname, row.typmod),
    nullable: !row.notNull,
    default: generated ? null : row.default,
    autoIncrement:
      row.identity !== '' ||
      (row.default !== null &&
        row.default.startsWith('nextval(') &&
        sequences.some((s) => s.column === row.name)),
    identity: row.identity === 'a' ? 'always' : row.identity === 'd' ? 'byDefault' : null,
    generated:
      generated && row.default !== null ? { expression: row.default, stored: row.generated === 's' } : null,
    comment: row.comment,
    collation: row.collation,
    enumValues: row.enumValues,
    isPrimaryKey: primaryKey.has(row.name),
    foreignKey:
      fk && referenced !== undefined
        ? { schema: fk.referencedSchema, table: fk.referencedTable, column: referenced }
        : null,
  };
}

/** `pg_size_pretty`'s units: 1024-based, rounded, switching unit at 10,240. */
export function prettySize(bytes: number): string {
  const units = ['bytes', 'kB', 'MB', 'GB', 'TB', 'PB'];
  let value = bytes;
  let unit = 0;
  while (Math.abs(value) >= 10 * 1024 - 0.5 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${Math.round(value)} ${units[unit] ?? ''}`;
}

function info(relation: RelationFacts): Record<string, string> {
  const out: Record<string, string> = { owner: relation.owner };
  const stored = relation.relkind === 'r' || relation.relkind === 'p' || relation.relkind === 'm';
  if (stored) out['tablespace'] = relation.tablespace ?? 'pg_default';
  out['persistence'] = PERSISTENCE[relation.persistence] ?? relation.persistence;
  if (relation.partitionKey !== null) out['partitionKey'] = relation.partitionKey;
  if (relation.parentName !== null)
    out['partitionOf'] = `${relation.parentSchema ?? ''}.${relation.parentName}`.replace(/^\./, '');
  if (relation.partitionBound !== null) out['partitionBound'] = relation.partitionBound;
  if (relation.totalBytes !== null) {
    out['totalSize'] = prettySize(Number(relation.totalBytes));
    out['totalBytes'] = relation.totalBytes;
  }
  if (stored && relation.reltuples >= 0) out['rowEstimate'] = String(Math.round(relation.reltuples));
  if (relation.options !== null && relation.options.length > 0) out['options'] = relation.options.join(', ');
  if (relation.foreignServer !== null) out['foreignServer'] = relation.foreignServer;
  return out;
}

/** The TableStructure for catalog rows: pure, so it is unit-tested without a server. */
export function buildStructure(database: string, t: TableCatalog): TableStructure {
  const { relation } = t;
  const kind = relationKind(relation.relkind, relation.isPartition) ?? 'table';
  const pk = t.constraints.find((c) => c.type === 'p');
  const foreignKeys: ForeignKeyDef[] = t.constraints
    .filter((c) => c.type === 'f')
    .map((c) => ({
      name: c.name,
      columns: c.columns,
      referencedSchema: c.refSchema,
      referencedTable: c.refTable ?? '',
      referencedColumns: c.refColumns,
      onUpdate: FK_ACTIONS[c.onUpdate] ?? 'noAction',
      onDelete: FK_ACTIONS[c.onDelete] ?? 'noAction',
    }));
  const primaryKey = new Set(pk?.columns ?? []);
  const indexes: IndexDef[] = t.indexes.map((i) => ({
    name: i.name,
    columns: i.columns.map((c) => ({
      name: c.name,
      expression: c.expression,
      order: i.ordered ? (c.desc ? 'desc' : 'asc') : null,
    })),
    unique: i.unique,
    primary: i.primary,
    method: i.method,
    where: i.where,
  }));
  const triggers: TriggerDef[] = t.triggers.map((row) => {
    const { timing, events } = triggerTiming(row.type);
    return { name: row.name, timing, events, definition: row.definition, enabled: row.enabled };
  });
  const definition = relation.definition === null ? null : relation.definition.trim().replace(/;$/, '');
  return {
    ref: ref(database, relation.schema, relation.name, kind),
    columns: t.columns.map((row) => columnDef(row, primaryKey, foreignKeys, t.sequences)),
    primaryKey: pk ? pk.columns : null,
    indexes,
    foreignKeys,
    referencedBy: t.referencedBy,
    checks: t.constraints
      .filter((c) => c.type === 'c')
      .map((c) => ({ name: c.name, expression: c.expression ?? c.definition })),
    uniques: t.constraints.filter((c) => c.type === 'u').map((c) => ({ name: c.name, columns: c.columns })),
    triggers,
    comment: relation.comment,
    info: info(relation),
    definition,
  };
}
