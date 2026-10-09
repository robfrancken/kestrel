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

const RELATION_SQL = `SELECT c.oid::text AS oid, n.nspname AS schema, c.relname AS name, c.relkind::text AS relkind,
  c.relispartition AS "isPartition", c.relpersistence::text AS persistence,
  pg_catalog.pg_get_userbyid(c.relowner) AS owner, ts.spcname AS tablespace,
  pg_catalog.obj_description(c.oid, 'pg_class') AS comment, c.reltuples::float8 AS reltuples,
  CASE WHEN c.relkind = 'p' THEN pg_catalog.pg_get_partkeydef(c.oid) END AS "partitionKey",
  CASE WHEN c.relispartition THEN pg_catalog.pg_get_expr(c.relpartbound, c.oid) END AS "partitionBound",
  pn.nspname AS "parentSchema", p.relname AS "parentName",
  CASE c.relkind
    WHEN 'p' THEN (SELECT sum(pg_catalog.pg_total_relation_size(t.relid))::text
                   FROM pg_catalog.pg_partition_tree(c.oid) t)
    WHEN 'r' THEN pg_catalog.pg_total_relation_size(c.oid)::text
    WHEN 'm' THEN pg_catalog.pg_total_relation_size(c.oid)::text
  END AS "totalBytes",
  CASE WHEN c.relkind IN ('v', 'm') THEN pg_catalog.pg_get_viewdef(c.oid, true) END AS definition,
  c.reloptions AS options, fs.srvname AS "foreignServer", ft.ftoptions AS "foreignOptions"
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_catalog.pg_tablespace ts ON ts.oid = c.reltablespace
LEFT JOIN pg_catalog.pg_inherits i ON i.inhrelid = c.oid AND c.relispartition
LEFT JOIN pg_catalog.pg_class p ON p.oid = i.inhparent
LEFT JOIN pg_catalog.pg_namespace pn ON pn.oid = p.relnamespace
LEFT JOIN pg_catalog.pg_foreign_table ft ON ft.ftrelid = c.oid
LEFT JOIN pg_catalog.pg_foreign_server fs ON fs.oid = ft.ftserver
WHERE c.relname = $2 AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  AND (n.nspname = $1 OR ($1::text IS NULL AND pg_catalog.pg_table_is_visible(c.oid)))`;

/** The attribute names of `keys` on `rel`, in key order. */
const keyNames = (keys: string, rel: string) =>
  `ARRAY(SELECT a.attname FROM unnest(${keys}) WITH ORDINALITY k(num, ord)
         JOIN pg_catalog.pg_attribute a ON a.attrelid = ${rel} AND a.attnum = k.num ORDER BY k.ord)`;

const COLUMNS_SQL = `SELECT a.attnum AS num, a.attname AS name,
  pg_catalog.format_type(a.atttypid, a.atttypmod) AS "dataType", t.typname,
  et.typname AS "elementType", a.atttypmod AS typmod, a.attnotnull AS "notNull",
  pg_catalog.pg_get_expr(ad.adbin, ad.adrelid) AS "default",
  a.attidentity::text AS identity, a.attgenerated::text AS generated,
  CASE WHEN a.attcollation <> t.typcollation THEN co.collname END AS collation,
  CASE WHEN a.attcollation <> t.typcollation THEN
    CASE WHEN cn.nspname = 'pg_catalog' THEN quote_ident(co.collname)
         ELSE quote_ident(cn.nspname) || '.' || quote_ident(co.collname) END
  END AS "collationSql",
  pg_catalog.col_description(a.attrelid, a.attnum) AS comment,
  (SELECT array_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_catalog.pg_enum e
   WHERE e.enumtypid = CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE t.oid END) AS "enumValues"
FROM pg_catalog.pg_attribute a
JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
LEFT JOIN pg_catalog.pg_type et ON et.oid = t.typelem AND t.typcategory = 'A'
LEFT JOIN pg_catalog.pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
LEFT JOIN pg_catalog.pg_collation co ON co.oid = a.attcollation
LEFT JOIN pg_catalog.pg_namespace cn ON cn.oid = co.collnamespace
WHERE a.attrelid = $1::oid AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY a.attnum`;

// A foreign key to a partitioned table also gets one hidden copy per referenced partition, on the same table.
const CONSTRAINTS_SQL = `SELECT con.conname AS name, con.contype::text AS type,
  pg_catalog.pg_get_constraintdef(con.oid) AS definition,
  CASE WHEN con.contype = 'c' THEN pg_catalog.pg_get_expr(con.conbin, con.conrelid, true) END AS expression,
  ${keyNames('con.conkey', 'con.conrelid')} AS columns,
  fn.nspname AS "refSchema", fc.relname AS "refTable",
  ${keyNames('con.confkey', 'con.confrelid')} AS "refColumns",
  con.confupdtype::text AS "onUpdate", con.confdeltype::text AS "onDelete",
  (con.conparentid <> 0 OR NOT con.conislocal) AS inherited
FROM pg_catalog.pg_constraint con
LEFT JOIN pg_catalog.pg_class fc ON fc.oid = con.confrelid
LEFT JOIN pg_catalog.pg_namespace fn ON fn.oid = fc.relnamespace
WHERE con.conrelid = $1::oid AND con.contype IN ('p', 'u', 'f', 'c', 'x')
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint pc
                  WHERE pc.oid = con.conparentid AND pc.conrelid = con.conrelid)
ORDER BY con.conname`;

const INDEXES_SQL = `SELECT ic.relname AS name, i.indisunique AS "unique", i.indisprimary AS "primary",
  am.amname AS method, pg_catalog.pg_get_expr(i.indpred, i.indrelid, true) AS "where",
  pg_catalog.pg_get_indexdef(i.indexrelid) AS definition,
  pg_catalog.pg_indexam_has_property(am.oid, 'can_order') AS ordered,
  (SELECT json_agg(json_build_object(
            'name', a.attname,
            'expression', CASE WHEN k.num = 0 THEN pg_catalog.pg_get_indexdef(i.indexrelid, k.ord::int, true) END,
            'desc', (k.opt & 1) = 1) ORDER BY k.ord)
   FROM unnest(i.indkey::int2[], i.indoption::int2[]) WITH ORDINALITY k(num, opt, ord)
   LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.num AND k.num <> 0
   WHERE k.ord <= i.indnkeyatts) AS columns,
  EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c
          WHERE c.conindid = i.indexrelid AND c.conrelid = i.indrelid AND c.contype IN ('p', 'u', 'x'))
    AS "constraint",
  EXISTS (SELECT 1 FROM pg_catalog.pg_inherits h WHERE h.inhrelid = i.indexrelid) AS inherited
FROM pg_catalog.pg_index i
JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
JOIN pg_catalog.pg_am am ON am.oid = ic.relam
WHERE i.indrelid = $1::oid
ORDER BY ic.relname`;

const TRIGGERS_SQL = `SELECT t.tgname AS name, t.tgtype::int AS type, pg_catalog.pg_get_triggerdef(t.oid) AS definition,
  t.tgenabled <> 'D' AS enabled, t.tgparentid <> 0 AS inherited
FROM pg_catalog.pg_trigger t
WHERE t.tgrelid = $1::oid AND NOT t.tgisinternal
ORDER BY t.tgname`;

// The parent of a partitioned foreign key is enough: its per-partition copies have a conparentid.
const REFERENCED_BY_SQL = `SELECT n.nspname AS schema, c.relname AS "table", con.conname AS name,
  ${keyNames('con.conkey', 'con.conrelid')} AS columns
FROM pg_catalog.pg_constraint con
JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE con.contype = 'f' AND con.confrelid = $1::oid AND con.conparentid = 0
ORDER BY n.nspname, c.relname, con.conname`;

/** The columns of sequences: shared with ddl.ts. */
export const SEQUENCE_COLUMNS = `sn.nspname AS schema, s.relname AS name,
  pg_catalog.format_type(q.seqtypid, NULL) AS type, q.seqstart::text AS start,
  q.seqincrement::text AS increment, q.seqmin::text AS min, q.seqmax::text AS max,
  q.seqcache::text AS cache, q.seqcycle AS cycle`;

// Identity sequences depend with deptype 'i' and are part of the column definition instead.
const SEQUENCES_SQL = `SELECT a.attname AS "column", ${SEQUENCE_COLUMNS}
FROM pg_catalog.pg_depend d
JOIN pg_catalog.pg_class s ON s.oid = d.objid AND s.relkind = 'S'
JOIN pg_catalog.pg_namespace sn ON sn.oid = s.relnamespace
JOIN pg_catalog.pg_sequence q ON q.seqrelid = s.oid
JOIN pg_catalog.pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.refclassid = 'pg_catalog.pg_class'::regclass
  AND d.refobjid = $1::oid AND d.deptype = 'a'
ORDER BY s.relname`;

export async function findRelation(
  catalog: Catalog,
  target: Pick<ObjectRef, 'database' | 'schema' | 'name'>,
): Promise<RelationFacts> {
  checkDatabase(catalog, target.database);
  const [relation] = await catalog.rows<RelationFacts>(RELATION_SQL, [target.schema, target.name]);
  if (!relation) throw notFound(target, 'table or view');
  return relation;
}

export async function loadTableCatalog(
  catalog: Catalog,
  target: Pick<ObjectRef, 'database' | 'schema' | 'name'>,
): Promise<TableCatalog> {
  const relation = await findRelation(catalog, target);
  const params = [relation.oid];
  const [columns, constraints, indexes, triggers, referencedBy, sequences] = await Promise.all([
    catalog.rows<ColumnRow>(COLUMNS_SQL, params),
    catalog.rows<ConstraintRow>(CONSTRAINTS_SQL, params),
    catalog.rows<IndexRow>(INDEXES_SQL, params),
    catalog.rows<TriggerRow>(TRIGGERS_SQL, params),
    catalog.rows<ReferenceRow>(REFERENCED_BY_SQL, params),
    catalog.rows<SequenceRow>(SEQUENCES_SQL, params),
  ]);
  return { relation, columns, constraints, indexes, triggers, referencedBy, sequences };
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
