import type { ColumnDef, FkAction, ForeignKeyDef, ObjectKind, TableStructure } from '@suite/contracts';

import { ref } from '#driver-postgres/introspect/catalog';
import { typeModifiers } from '#driver-postgres/introspect/table';

// A Redshift table's structure (WP 5.6 plan §2.3, Task 5.2), from plain-text catalog rows: booleans are `t` or `f`,
// numbers and key lists (`{1,2}`) are text. Redshift has no indexes, triggers, checks or sequences; its keys are
// informational, and the Info tab says so beside the distribution style and key and the sort key (Q7).

export interface RelationRow {
  oid: string;
  relkind: string;
  diststyle: string | null;
  reltuples: string | null;
  owner: string | null;
  comment: string | null;
}

export interface ColumnRow {
  num: string;
  name: string;
  dataType: string;
  typname: string;
  typmod: string;
  notNull: string;
  default: string | null;
  comment: string | null;
  distKey: string;
  sortKeyOrd: string;
}

export interface ConstraintRow {
  name: string;
  type: string;
  conkey: string | null;
  confkey: string | null;
  refOid: string | null;
  refSchema: string | null;
  refTable: string | null;
  onUpdate: string;
  onDelete: string;
}

export interface TableRows {
  relation: RelationRow;
  columns: ColumnRow[];
  constraints: ConstraintRow[];
  /** Each referenced table's column names by number, by its oid. */
  referenced: Map<string, Map<number, string>>;
}

const flag = (text: string | null | undefined): boolean => text === 't' || text === 'true';

/** `{1,2}` → [1, 2]. */
export const keyNumbers = (text: string | null): number[] =>
  (text ?? '')
    .replace(/^\{|\}$/g, '')
    .split(',')
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);

const DIST_STYLES: Record<string, string> = {
  '0': 'EVEN',
  '1': 'KEY',
  '8': 'ALL',
  '10': 'AUTO (ALL)',
  '11': 'AUTO (EVEN)',
  '12': 'AUTO (KEY)',
};

const FK_ACTIONS: Record<string, FkAction> = {
  a: 'noAction',
  r: 'restrict',
  c: 'cascade',
  n: 'setNull',
  d: 'setDefault',
};

/** An identity column's default, as pg_attrdef holds it: `"identity"(<oid>, <column>, '<seed>,<step>'::text)`. */
const IDENTITY = /^"identity"\(/;

function info(rows: TableRows): Record<string, string> {
  const out: Record<string, string> = {};
  if (rows.relation.owner !== null) out['owner'] = rows.relation.owner;
  if (rows.relation.relkind === 'r') {
    out['distStyle'] = DIST_STYLES[rows.relation.diststyle ?? ''] ?? rows.relation.diststyle ?? 'unknown';
    const distKey = rows.columns.find((column) => flag(column.distKey));
    if (distKey) out['distKey'] = distKey.name;
    const sorted = rows.columns
      .map((column) => ({ name: column.name, ord: Number(column.sortKeyOrd) }))
      .filter((column) => Number.isInteger(column.ord) && column.ord !== 0)
      .sort((a, b) => Math.abs(a.ord) - Math.abs(b.ord));
    if (sorted.length > 0)
      out['sortKey'] =
        `${sorted.some((column) => column.ord < 0) ? 'INTERLEAVED' : 'COMPOUND'} (${sorted.map((c) => c.name).join(', ')})`;
    out['constraints'] = 'Not enforced';
    const estimate = Number(rows.relation.reltuples);
    if (rows.relation.reltuples !== null && Number.isFinite(estimate) && estimate >= 0)
      out['rowEstimate'] = String(Math.round(estimate));
  }
  return out;
}

/** The TableStructure for Redshift's catalog rows: pure, so it is unit-tested on fixtures. */
export function buildRedshiftStructure(
  database: string,
  schema: string,
  name: string,
  kind: ObjectKind,
  rows: TableRows,
): TableStructure {
  const byNumber = new Map(rows.columns.map((column) => [Number(column.num), column.name]));
  const names = (keys: string | null, from = byNumber): string[] =>
    keyNumbers(keys).map((n) => from.get(n) ?? `#${n}`);
  const pk = rows.constraints.find((constraint) => constraint.type === 'p');
  const primaryKey = new Set(names(pk?.conkey ?? null));
  const foreignKeys: ForeignKeyDef[] = rows.constraints
    .filter((constraint) => constraint.type === 'f')
    .map((constraint) => ({
      name: constraint.name,
      columns: names(constraint.conkey),
      referencedSchema: constraint.refSchema,
      referencedTable: constraint.refTable ?? '',
      referencedColumns: names(
        constraint.confkey,
        rows.referenced.get(constraint.refOid ?? '') ?? new Map<number, string>(),
      ),
      onUpdate: FK_ACTIONS[constraint.onUpdate] ?? 'noAction',
      onDelete: FK_ACTIONS[constraint.onDelete] ?? 'noAction',
    }));
  const columns = rows.columns.map((row): ColumnDef => {
    const identity = row.default !== null && IDENTITY.test(row.default);
    const fk = foreignKeys.find((f) => f.columns.length === 1 && f.columns[0] === row.name);
    const referenced = fk?.referencedColumns[0];
    return {
      name: row.name,
      ordinal: Number(row.num),
      dataType: row.dataType,
      baseType: row.typname,
      ...typeModifiers(row.typname, Number(row.typmod)),
      nullable: !flag(row.notNull),
      default: identity ? null : row.default,
      autoIncrement: identity,
      identity: null,
      generated: null,
      comment: row.comment,
      collation: null,
      enumValues: null,
      isPrimaryKey: primaryKey.has(row.name),
      foreignKey:
        fk && referenced !== undefined
          ? { schema: fk.referencedSchema, table: fk.referencedTable, column: referenced }
          : null,
    };
  });
  return {
    ref: ref(database, schema, name, kind),
    columns,
    primaryKey: pk ? [...primaryKey] : null,
    indexes: [],
    foreignKeys,
    referencedBy: [],
    checks: [],
    uniques: rows.constraints
      .filter((constraint) => constraint.type === 'u')
      .map((constraint) => ({ name: constraint.name, columns: names(constraint.conkey) })),
    triggers: [],
    comment: rows.relation.comment,
    info: info(rows),
    definition: null,
  };
}
