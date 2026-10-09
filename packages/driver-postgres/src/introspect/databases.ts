import type { SchemaInfo } from '@suite/contracts';

import { HIDDEN_SCHEMAS, checkDatabase, type Catalog } from './catalog';

// Databases and schemas (WP 1.1 item 7).

/** Connectable, non-template databases. */
export async function listDatabases(catalog: Catalog): Promise<string[]> {
  const rows = await catalog.rows<{ name: string }>(
    `SELECT datname AS name FROM pg_catalog.pg_database
     WHERE datallowconn AND NOT datistemplate ORDER BY datname`,
  );
  return rows.map((row) => row.name);
}

/** Every schema except `pg_toast*` and `pg_temp*`; `pg_catalog` and `information_schema` are system schemas. */
export async function listSchemas(catalog: Catalog, database: string | null): Promise<SchemaInfo[]> {
  checkDatabase(catalog, database);
  return catalog.rows<SchemaInfo>(
    `SELECT n.nspname AS name, n.nspname IN ('pg_catalog', 'information_schema') AS "isSystem"
     FROM pg_catalog.pg_namespace n WHERE ${HIDDEN_SCHEMAS} ORDER BY n.nspname`,
  );
}
