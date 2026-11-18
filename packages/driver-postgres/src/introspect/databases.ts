import type { SchemaInfo } from '@suite/contracts';

import { checkDatabase, type Catalog } from './catalog';
import type { CatalogSql } from './sql';

// Databases and schemas (WP 1.1 item 7).

/** Connectable, non-template databases. */
export async function listDatabases(catalog: Catalog, sql: CatalogSql): Promise<string[]> {
  const rows = await catalog.rows<{ name: string }>(sql.DATABASES);
  return rows.map((row) => row.name);
}

/** Every schema except `pg_toast*` and `pg_temp*`; `pg_catalog` and `information_schema` are system schemas. */
export async function listSchemas(
  catalog: Catalog,
  sql: CatalogSql,
  database: string | null,
): Promise<SchemaInfo[]> {
  checkDatabase(catalog, database);
  return catalog.rows<SchemaInfo>(sql.SCHEMAS);
}
