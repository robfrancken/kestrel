import type { DataTypeSpec, ObjectRef } from '@suite/contracts';

import { HIDDEN_SCHEMAS, checkDatabase, type Catalog } from './catalog';
import { findRelation } from './table';

// User-defined types and row estimates (WP 1.1 item 7).

/** `format_type` names a type the way SQL must write it here: qualified only when it isn't on the search path. */
const TYPES_SQL = `SELECT pg_catalog.format_type(t.oid, NULL) AS name, t.typtype::text AS typtype,
  coalesce(bt.typcategory, t.typcategory)::text AS category
FROM pg_catalog.pg_type t
JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
LEFT JOIN pg_catalog.pg_type bt ON bt.oid = t.typbasetype AND t.typtype = 'd'
LEFT JOIN pg_catalog.pg_class r ON r.oid = t.typrelid
WHERE (t.typtype IN ('e', 'd') OR (t.typtype = 'c' AND r.relkind = 'c'))
  AND ${HIDDEN_SCHEMAS} AND n.nspname NOT IN ('pg_catalog', 'information_schema')
ORDER BY n.nspname, t.typname`;

/** pg_type.typcategory → the type picker's category. */
const CATEGORIES: Record<string, DataTypeSpec['category']> = {
  N: 'numeric',
  S: 'text',
  D: 'datetime',
  T: 'datetime',
  B: 'boolean',
  A: 'array',
  I: 'network',
  G: 'geometry',
  E: 'enum',
};

const category = (typtype: string, typcategory: string): DataTypeSpec['category'] =>
  typtype === 'e' ? 'enum' : (CATEGORIES[typcategory] ?? 'other');

export async function listTypes(catalog: Catalog, database: string | null): Promise<DataTypeSpec[]> {
  checkDatabase(catalog, database);
  const rows = await catalog.rows<{ name: string; typtype: string; category: string }>(TYPES_SQL);
  return rows.map((row) => ({
    name: row.name,
    category: category(row.typtype, row.category),
    params: 'none',
    userDefined: true,
  }));
}

const ESTIMATE_SQL = `SELECT CASE WHEN c.relkind = 'p' THEN
    (SELECT sum(p.reltuples)::float8 FROM pg_catalog.pg_partition_tree(c.oid) t
     JOIN pg_catalog.pg_class p ON p.oid = t.relid WHERE t.isleaf AND p.reltuples >= 0)
  WHEN c.reltuples >= 0 THEN c.reltuples::float8 END AS estimate
FROM pg_catalog.pg_class c WHERE c.oid = $1::oid`;

/** `reltuples`, or the sum over a partitioned table's leaves; null when never analyzed or not a table. */
export async function estimateCount(catalog: Catalog, target: ObjectRef): Promise<number | null> {
  const relation = await findRelation(catalog, target);
  if (!['r', 'p', 'm', 'f'].includes(relation.relkind)) return null;
  const [row] = await catalog.rows<{ estimate: number | null }>(ESTIMATE_SQL, [relation.oid]);
  return row?.estimate === null || row?.estimate === undefined ? null : Math.round(row.estimate);
}
