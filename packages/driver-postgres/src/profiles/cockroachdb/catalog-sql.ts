import { POSTGRES_CATALOG_SQL, type CatalogSql } from '#driver-postgres/introspect/sql';

// CockroachDB's catalog queries (WP 5.6 plan §2.2, Task 4.2): Postgres's, with the ones that name what CockroachDB
// 25.4 lacks replaced. A function or setting that doesn't exist fails the whole query, even in a branch that never
// runs: pg_total_relation_size, pg_partition_tree, pg_indexam_has_property, pg_get_triggerdef and block_size. Each
// replacement edits Postgres's text, so the two stay in step; one that no longer matches throws when this loads.

/** `sql` with `from` replaced by `to`; throws when `from` isn't in it. */
function replaced(sql: string, from: string, to: string): string {
  if (!sql.includes(from)) throw new Error(`CockroachDB's catalog SQL no longer matches Postgres's: ${from}`);
  return sql.replace(from, to);
}

const P = POSTGRES_CATALOG_SQL;

export const COCKROACH_CATALOG_SQL: CatalogSql = {
  ...P,
  // crdb_internal and pg_extension (PostGIS's tables) are CockroachDB's own.
  SCHEMAS: replaced(
    P.SCHEMAS,
    `n.nspname IN ('pg_catalog', 'information_schema') AS "isSystem"`,
    `n.nspname IN ('pg_catalog', 'information_schema', 'crdb_internal', 'pg_extension') AS "isSystem"`,
  ),
  // relpages is NULL, and there is no block_size.
  RELATIONS: replaced(
    P.RELATIONS,
    `CASE WHEN c.relkind IN ('r', 'm', 'i') THEN c.relpages::float8 * current_setting('block_size')::float8 END
    AS "sizeBytes"`,
    `NULL::float8 AS "sizeBytes"`,
  ),
  // Neither pg_total_relation_size nor pg_partition_tree, and no partitions.
  RELATION: replaced(
    P.RELATION,
    `CASE c.relkind
    WHEN 'p' THEN (SELECT sum(pg_catalog.pg_total_relation_size(t.relid))::text
                   FROM pg_catalog.pg_partition_tree(c.oid) t)
    WHEN 'r' THEN pg_catalog.pg_total_relation_size(c.oid)::text
    WHEN 'm' THEN pg_catalog.pg_total_relation_size(c.oid)::text
  END AS "totalBytes"`,
    `NULL::text AS "totalBytes"`,
  ),
  // A table without a primary key has a hidden rowid key column (Q6).
  COLUMNS: replaced(P.COLUMNS, `a.attname AS name,`, `a.attname AS name, a.attishidden AS hidden,`),
  // No pg_indexam_has_property: CockroachDB's default `prefix` indexes are ordered, `inverted` ones aren't. The method
  // is left out for `prefix`, so DDL and the structure editor don't write `USING prefix`.
  INDEXES: replaced(
    replaced(
      P.INDEXES,
      `pg_catalog.pg_indexam_has_property(am.oid, 'can_order') AS ordered`,
      `am.amname = 'prefix' AS ordered`,
    ),
    `am.amname AS method`,
    `nullif(am.amname, 'prefix') AS method`,
  ),
  // No pg_get_triggerdef: the introspector reads each definition with SHOW CREATE TRIGGER.
  TABLE_TRIGGERS: replaced(
    P.TABLE_TRIGGERS,
    `pg_catalog.pg_get_triggerdef(t.oid) AS definition`,
    `NULL::text AS definition`,
  ),
  DDL_TRIGGER: replaced(
    P.DDL_TRIGGER,
    `pg_catalog.pg_get_triggerdef(t.oid) AS definition`,
    `NULL::text AS definition`,
  ),
  // No partitions; reltuples is NULL, so the estimate is null.
  ESTIMATE: `SELECT CASE WHEN c.reltuples >= 0 THEN c.reltuples::float8 END AS estimate
FROM pg_catalog.pg_class c WHERE c.oid = $1::oid`,
  COMPLETION_COLUMNS: replaced(
    P.COMPLETION_COLUMNS,
    `a.attnum > 0 AND NOT a.attisdropped`,
    `a.attnum > 0 AND NOT a.attisdropped AND NOT a.attishidden`,
  ),
};
