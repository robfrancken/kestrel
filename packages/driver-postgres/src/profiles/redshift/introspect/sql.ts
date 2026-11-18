// Redshift's catalog queries (WP 5.6 plan §2.3, Task 5.2). Its catalog rows come back as plain text (`catalogRows:
// 'plain'`): there is no json_agg, json_build_object, unnest or array to gather them with, and the introspector parses
// them. Each query reads pg_catalog or SVV views, never both, and never a user table: a leader-node function can't
// join a compute-node table. Joins between them happen in TypeScript. PG_TABLE_DEF isn't used (it lists only the
// search path's schemas), nor SVV_TABLE_INFO (superuser-only, and it leaves out empty tables).

export const REDSHIFT_CATALOG_SQL = {
  /** Connectable, non-template databases. */
  DATABASES: `SELECT datname AS name FROM pg_catalog.pg_database
WHERE datallowconn AND NOT datistemplate ORDER BY datname`,
  SCHEMAS: `SELECT nspname AS name FROM pg_catalog.pg_namespace
WHERE nspname !~ '^pg_(toast|temp)' ORDER BY nspname`,
  SCOPE: `SELECT current_schema() AS "defaultSchema"`,
  /** Tables and views of schema $1; materialized views are views here, marked from MATVIEWS. */
  RELATIONS: `SELECT n.nspname AS schema, c.relname AS name, c.relkind AS relkind, d.description AS comment
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_catalog.pg_description d ON d.objoid = c.oid AND d.objsubid = 0
WHERE c.relkind IN ('r', 'v') AND n.nspname = $1
ORDER BY c.relname`,
  MATVIEWS: `SELECT schema_name AS schema, name FROM svv_mv_info
WHERE database_name = current_database() AND schema_name = $1
ORDER BY name`,
  /** Functions and stored procedures of schema $1, with their argument types as SHOW PROCEDURE takes them. */
  ROUTINES: `SELECT schema_name AS schema, function_name AS name, function_type AS type, argument_type AS signature
FROM svv_redshift_functions
WHERE database_name = current_database() AND schema_name = $1
ORDER BY function_name, argument_type`,
  /** Relation $2 of schema $1: its distribution style (0 EVEN, 1 KEY, 8 ALL, 10–12 AUTO) and row estimate. */
  RELATION: `SELECT c.oid AS oid, c.relkind AS relkind, c.reldiststyle AS diststyle, c.reltuples AS reltuples,
  pg_catalog.pg_get_userbyid(c.relowner) AS owner, d.description AS comment
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_catalog.pg_description d ON d.objoid = c.oid AND d.objsubid = 0
WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'v')`,
  /** Columns of relation $1, with Redshift's distribution key flag and sort key position (negative: interleaved). */
  COLUMNS: `SELECT a.attnum AS num, a.attname AS name, pg_catalog.format_type(a.atttypid, a.atttypmod) AS "dataType",
  t.typname AS typname, a.atttypmod AS typmod, a.attnotnull AS "notNull",
  pg_catalog.pg_get_expr(ad.adbin, ad.adrelid) AS "default", d.description AS comment,
  a.attisdistkey AS "distKey", a.attsortkeyord AS "sortKeyOrd"
FROM pg_catalog.pg_attribute a
JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
LEFT JOIN pg_catalog.pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
LEFT JOIN pg_catalog.pg_description d ON d.objoid = a.attrelid AND d.objsubid = a.attnum
WHERE a.attrelid = $1::oid AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY a.attnum`,
  /** Keys of relation $1 (informational: Redshift doesn't enforce them); `conkey` comes as text, `{1,2}`. */
  CONSTRAINTS: `SELECT con.conname AS name, con.contype AS type, con.conkey AS conkey, con.confkey AS confkey,
  con.confrelid AS "refOid", fn.nspname AS "refSchema", fc.relname AS "refTable",
  con.confupdtype AS "onUpdate", con.confdeltype AS "onDelete"
FROM pg_catalog.pg_constraint con
LEFT JOIN pg_catalog.pg_class fc ON fc.oid = con.confrelid
LEFT JOIN pg_catalog.pg_namespace fn ON fn.oid = fc.relnamespace
WHERE con.conrelid = $1::oid AND con.contype IN ('p', 'u', 'f')
ORDER BY con.conname`,
  /** The column names of relation $1, for the columns a foreign key references. */
  REF_COLUMNS: `SELECT a.attnum AS num, a.attname AS name FROM pg_catalog.pg_attribute a
WHERE a.attrelid = $1::oid AND a.attnum > 0 AND NOT a.attisdropped`,
  /** Every column of schema $1's tables and views, for completion. */
  COMPLETION_COLUMNS: `SELECT c.relname AS "table", a.attname AS name,
  pg_catalog.format_type(a.atttypid, a.atttypmod) AS "dataType"
FROM pg_catalog.pg_attribute a
JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $1 AND c.relkind IN ('r', 'v') AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY c.relname, a.attnum`,
};

export type RedshiftQuery = keyof typeof REDSHIFT_CATALOG_SQL;
