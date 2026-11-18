import type { DataTypeSpec, ObjectRef } from '@suite/contracts';

import { checkDatabase, type Catalog } from './catalog';
import type { CatalogSql } from './sql';
import { findRelation } from './table';

// User-defined types and row estimates (WP 1.1 item 7).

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

export async function listTypes(
  catalog: Catalog,
  sql: CatalogSql,
  database: string | null,
): Promise<DataTypeSpec[]> {
  checkDatabase(catalog, database);
  const rows = await catalog.rows<{ name: string; typtype: string; category: string }>(sql.USER_TYPES);
  return rows.map((row) => ({
    name: row.name,
    category: category(row.typtype, row.category),
    params: 'none',
    userDefined: true,
  }));
}

/** `reltuples`, or the sum over a partitioned table's leaves; null when never analyzed or not a table. */
export async function estimateCount(
  catalog: Catalog,
  sql: CatalogSql,
  target: ObjectRef,
): Promise<number | null> {
  const relation = await findRelation(catalog, sql, target);
  if (!['r', 'p', 'm', 'f'].includes(relation.relkind)) return null;
  const [row] = await catalog.rows<{ estimate: number | null }>(sql.ESTIMATE, [relation.oid]);
  return row?.estimate === null || row?.estimate === undefined ? null : Math.round(row.estimate);
}
