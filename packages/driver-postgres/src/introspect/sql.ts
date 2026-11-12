import { HIDDEN_SCHEMAS } from './catalog';

// Every pg_catalog query the introspector runs (WP 1.1 item 7), as one record a profile can replace query by query
// (WP 5.6): CockroachDB's catalogs differ from Postgres's in a few places.

/** With no schema, every schema the explorer shows except the system ones. */
const schemaFilter = (column = 'n.nspname') =>
  `${HIDDEN_SCHEMAS} AND (($1::text IS NULL AND ${column} NOT IN ('pg_catalog', 'information_schema'))
     OR ${column} = $1)`;

/** The attribute names of `keys` on `rel`, in key order. */
const keyNames = (keys: string, rel: string) =>
  `ARRAY(SELECT a.attname FROM unnest(${keys}) WITH ORDINALITY k(num, ord)
         JOIN pg_catalog.pg_attribute a ON a.attrelid = ${rel} AND a.attnum = k.num ORDER BY k.ord)`;

/** The columns of sequences: SEQUENCES and DDL_SEQUENCE share them. */
const SEQUENCE_COLUMNS = `sn.nspname AS schema, s.relname AS name,
  pg_catalog.format_type(q.seqtypid, NULL) AS type, q.seqstart::text AS start,
  q.seqincrement::text AS increment, q.seqmin::text AS min, q.seqmax::text AS max,
  q.seqcache::text AS cache, q.seqcycle AS cycle`;

/** User schemas, plus any system schema the search path names explicitly. */
const VISIBLE = `${HIDDEN_SCHEMAS} AND (n.nspname NOT IN ('pg_catalog', 'information_schema') OR n.nspname = ANY($1))`;

export const POSTGRES_CATALOG_SQL = {
  // databases() and schemas()
  /** Connectable, non-template databases. */
  DATABASES: `SELECT datname AS name FROM pg_catalog.pg_database
     WHERE datallowconn AND NOT datistemplate ORDER BY datname`,
  /** Every schema except `pg_toast*` and `pg_temp*`; `pg_catalog` and `information_schema` are system schemas. */
  SCHEMAS: `SELECT n.nspname AS name, n.nspname IN ('pg_catalog', 'information_schema') AS "isSystem"
     FROM pg_catalog.pg_namespace n WHERE ${HIDDEN_SCHEMAS} ORDER BY n.nspname`,

  // objects()
  /** `parent` is a partition's parent table or an index's table. */
  RELATIONS: `SELECT n.nspname AS schema, c.relname AS name, c.relkind::text AS relkind,
  c.relispartition AS "isPartition", coalesce(p.relname, xt.relname) AS parent, d.description AS comment,
  c.reltuples::float8 AS reltuples,
  CASE WHEN c.relkind IN ('r', 'm', 'i') THEN c.relpages::float8 * current_setting('block_size')::float8 END
    AS "sizeBytes"
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_catalog.pg_inherits i ON i.inhrelid = c.oid AND c.relispartition
LEFT JOIN pg_catalog.pg_class p ON p.oid = i.inhparent
LEFT JOIN pg_catalog.pg_index x ON x.indexrelid = c.oid
LEFT JOIN pg_catalog.pg_class xt ON xt.oid = x.indrelid
LEFT JOIN pg_catalog.pg_description d
  ON d.objoid = c.oid AND d.classoid = 'pg_catalog.pg_class'::regclass AND d.objsubid = 0
WHERE c.relkind = ANY($2::"char"[]) AND ${schemaFilter()}
ORDER BY n.nspname, c.relname`,
  ROUTINES: `SELECT n.nspname AS schema, p.proname AS name, p.prokind::text AS prokind,
  pg_catalog.pg_get_function_identity_arguments(p.oid) AS signature, d.description AS comment
FROM pg_catalog.pg_proc p
JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
LEFT JOIN pg_catalog.pg_description d
  ON d.objoid = p.oid AND d.classoid = 'pg_catalog.pg_proc'::regclass AND d.objsubid = 0
WHERE p.prokind = ANY($2::"char"[]) AND ${schemaFilter()}
ORDER BY n.nspname, p.proname, signature`,
  /** Triggers name their table in `parent`. */
  TRIGGERS: `SELECT n.nspname AS schema, t.tgname AS name, c.relname AS parent, d.description AS comment
FROM pg_catalog.pg_trigger t
JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_catalog.pg_description d
  ON d.objoid = t.oid AND d.classoid = 'pg_catalog.pg_trigger'::regclass AND d.objsubid = 0
WHERE NOT t.tgisinternal AND ${schemaFilter()}
ORDER BY n.nspname, t.tgname, c.relname`,
  /** Enums, domains and stand-alone composite types (not the row types every table has). */
  TYPES: `SELECT n.nspname AS schema, t.typname AS name, NULL::text AS parent, d.description AS comment
FROM pg_catalog.pg_type t
JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
LEFT JOIN pg_catalog.pg_class c ON c.oid = t.typrelid
LEFT JOIN pg_catalog.pg_description d
  ON d.objoid = t.oid AND d.classoid = 'pg_catalog.pg_type'::regclass AND d.objsubid = 0
WHERE (t.typtype IN ('e', 'd') OR (t.typtype = 'c' AND c.relkind = 'c')) AND ${schemaFilter()}
ORDER BY n.nspname, t.typname`,

  // table(), and ddl() of tables and views
  RELATION: `SELECT c.oid::text AS oid, n.nspname AS schema, c.relname AS name, c.relkind::text AS relkind,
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
  AND (n.nspname = $1 OR ($1::text IS NULL AND pg_catalog.pg_table_is_visible(c.oid)))`,
  COLUMNS: `SELECT a.attnum AS num, a.attname AS name,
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
ORDER BY a.attnum`,
  // A foreign key to a partitioned table also gets one hidden copy per referenced partition, on the same table.
  CONSTRAINTS: `SELECT con.conname AS name, con.contype::text AS type,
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
ORDER BY con.conname`,
  INDEXES: `SELECT ic.relname AS name, i.indisunique AS "unique", i.indisprimary AS "primary",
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
ORDER BY ic.relname`,
  TABLE_TRIGGERS: `SELECT t.tgname AS name, t.tgtype::int AS type, pg_catalog.pg_get_triggerdef(t.oid) AS definition,
  t.tgenabled <> 'D' AS enabled, t.tgparentid <> 0 AS inherited
FROM pg_catalog.pg_trigger t
WHERE t.tgrelid = $1::oid AND NOT t.tgisinternal
ORDER BY t.tgname`,
  // The parent of a partitioned foreign key is enough: its per-partition copies have a conparentid.
  REFERENCED_BY: `SELECT n.nspname AS schema, c.relname AS "table", con.conname AS name,
  ${keyNames('con.conkey', 'con.conrelid')} AS columns
FROM pg_catalog.pg_constraint con
JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE con.contype = 'f' AND con.confrelid = $1::oid AND con.conparentid = 0
ORDER BY n.nspname, c.relname, con.conname`,
  // Identity sequences depend with deptype 'i' and are part of the column definition instead.
  SEQUENCES: `SELECT a.attname AS "column", ${SEQUENCE_COLUMNS}
FROM pg_catalog.pg_depend d
JOIN pg_catalog.pg_class s ON s.oid = d.objid AND s.relkind = 'S'
JOIN pg_catalog.pg_namespace sn ON sn.oid = s.relnamespace
JOIN pg_catalog.pg_sequence q ON q.seqrelid = s.oid
JOIN pg_catalog.pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.refclassid = 'pg_catalog.pg_class'::regclass
  AND d.refobjid = $1::oid AND d.deptype = 'a'
ORDER BY s.relname`,

  // estimateCount()
  ESTIMATE: `SELECT CASE WHEN c.relkind = 'p' THEN
    (SELECT sum(p.reltuples)::float8 FROM pg_catalog.pg_partition_tree(c.oid) t
     JOIN pg_catalog.pg_class p ON p.oid = t.relid WHERE t.isleaf AND p.reltuples >= 0)
  WHEN c.reltuples >= 0 THEN c.reltuples::float8 END AS estimate
FROM pg_catalog.pg_class c WHERE c.oid = $1::oid`,

  // completion()
  SCOPE: `SELECT current_schema() AS "defaultSchema", current_schemas(false) AS "searchPath",
  ARRAY(SELECT n.nspname FROM pg_catalog.pg_namespace n WHERE ${HIDDEN_SCHEMAS} ORDER BY n.nspname) AS schemas`,
  COMPLETION_TABLES: `SELECT n.nspname AS schema, c.relname AS name, c.relkind::text AS relkind,
  c.relispartition AS "isPartition"
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND ${VISIBLE}
ORDER BY n.nspname, c.relname`,
  COMPLETION_COLUMNS: `SELECT n.nspname AS schema, c.relname AS name,
  json_agg(json_build_object('name', a.attname, 'dataType', pg_catalog.format_type(a.atttypid, a.atttypmod))
           ORDER BY a.attnum) AS columns
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname = ANY($1)
GROUP BY n.nspname, c.relname`,
  COMPLETION_FUNCTIONS: `SELECT n.nspname AS schema, p.proname AS name,
  pg_catalog.pg_get_function_identity_arguments(p.oid) AS signature
FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
WHERE p.prokind IN ('f', 'p') AND ${VISIBLE}
ORDER BY n.nspname, p.proname, signature`,

  // types()
  /** `format_type` names a type the way SQL must write it here: qualified only when it isn't on the search path. */
  USER_TYPES: `SELECT pg_catalog.format_type(t.oid, NULL) AS name, t.typtype::text AS typtype,
  coalesce(bt.typcategory, t.typcategory)::text AS category
FROM pg_catalog.pg_type t
JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
LEFT JOIN pg_catalog.pg_type bt ON bt.oid = t.typbasetype AND t.typtype = 'd'
LEFT JOIN pg_catalog.pg_class r ON r.oid = t.typrelid
WHERE (t.typtype IN ('e', 'd') OR (t.typtype = 'c' AND r.relkind = 'c'))
  AND ${HIDDEN_SCHEMAS} AND n.nspname NOT IN ('pg_catalog', 'information_schema')
ORDER BY n.nspname, t.typname`,

  // ddl() of everything else
  DDL_ROUTINES: `SELECT pg_catalog.pg_get_functiondef(p.oid) AS definition
FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
WHERE p.proname = $2 AND p.prokind = $3 AND (n.nspname = $1 OR ($1::text IS NULL AND pg_catalog.pg_function_is_visible(p.oid)))
  AND ($4::text IS NULL OR pg_catalog.pg_get_function_identity_arguments(p.oid) = $4)
ORDER BY pg_catalog.pg_get_function_identity_arguments(p.oid)`,
  DDL_SEQUENCE: `SELECT ${SEQUENCE_COLUMNS}
FROM pg_catalog.pg_class s
JOIN pg_catalog.pg_namespace sn ON sn.oid = s.relnamespace
JOIN pg_catalog.pg_sequence q ON q.seqrelid = s.oid
WHERE s.relname = $2 AND s.relkind = 'S'
  AND (sn.nspname = $1 OR ($1::text IS NULL AND pg_catalog.pg_table_is_visible(s.oid)))`,
  DDL_TRIGGER: `SELECT pg_catalog.pg_get_triggerdef(t.oid) AS definition, t.tgenabled <> 'D' AS enabled,
  n.nspname AS schema, c.relname AS "table", t.tgname AS name
FROM pg_catalog.pg_trigger t
JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE t.tgname = $2 AND NOT t.tgisinternal
  AND (n.nspname = $1 OR ($1::text IS NULL AND pg_catalog.pg_table_is_visible(c.oid)))
  -- A trigger's ref carries its table in \`signature\` (objects() sets it); without one, every table's trigger.
  AND ($3::text IS NULL OR c.relname = $3)
ORDER BY c.relname`,
  DDL_INDEX: `SELECT pg_catalog.pg_get_indexdef(c.oid) AS definition
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relname = $2 AND c.relkind IN ('i', 'I')
  AND (n.nspname = $1 OR ($1::text IS NULL AND pg_catalog.pg_table_is_visible(c.oid)))`,
  DDL_TYPE: `SELECT n.nspname AS schema, t.typname AS name, t.typtype::text AS typtype,
  pg_catalog.format_type(t.typbasetype, t.typtypmod) AS "baseType", t.typnotnull AS "notNull",
  t.typdefault AS "default", pg_catalog.obj_description(t.oid, 'pg_type') AS comment,
  CASE WHEN t.typcollation <> bt.typcollation THEN quote_ident(cn.nspname) || '.' || quote_ident(co.collname)
  END AS "collationSql",
  (SELECT array_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_catalog.pg_enum e WHERE e.enumtypid = t.oid)
    AS labels,
  (SELECT coalesce(json_agg(json_build_object('name', c.conname, 'definition',
                                              pg_catalog.pg_get_constraintdef(c.oid)) ORDER BY c.conname), '[]')
   FROM pg_catalog.pg_constraint c WHERE c.contypid = t.oid AND c.contype = 'c') AS constraints,
  (SELECT coalesce(json_agg(json_build_object('name', a.attname, 'dataType',
                                              pg_catalog.format_type(a.atttypid, a.atttypmod)) ORDER BY a.attnum), '[]')
   FROM pg_catalog.pg_attribute a WHERE a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped)
    AS attributes
FROM pg_catalog.pg_type t
JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
LEFT JOIN pg_catalog.pg_type bt ON bt.oid = t.typbasetype
LEFT JOIN pg_catalog.pg_collation co ON co.oid = t.typcollation
LEFT JOIN pg_catalog.pg_namespace cn ON cn.oid = co.collnamespace
LEFT JOIN pg_catalog.pg_class r ON r.oid = t.typrelid
WHERE t.typname = $2 AND (t.typtype IN ('e', 'd') OR (t.typtype = 'c' AND r.relkind = 'c'))
  AND (n.nspname = $1 OR ($1::text IS NULL AND pg_catalog.pg_type_is_visible(t.oid)))`,
};

/** A profile's catalog queries, by name: Postgres's, or a copy with some replaced. */
export type CatalogSql = { readonly [K in keyof typeof POSTGRES_CATALOG_SQL]: string };

/** `sql` with `from` replaced by `to`; throws when `from` isn't in it, so a query edit can't silently skip it. */
function edited(sql: string, from: string, to: string): string {
  if (!sql.includes(from)) throw new Error(`The catalog query no longer contains: ${from}`);
  return sql.replace(from, to);
}

/** One table's query (filtered on `column = $1::oid`) for every relation in `$1::oid[]`, each row naming it in `rel`. */
const forRelations = (sql: string, column: string): string =>
  edited(sql, `${column} = $1::oid`, `${column} = ANY($1::oid[])`).replace(
    /^SELECT /,
    `SELECT ${column}::text AS rel, `,
  );

/**
 * The queries of `tables(scope)` (WP 5.12): `table()`'s own, for every table, view and materialized view of a scope
 * at once (not partitions or foreign tables, as `objects()` lists them). They are derived from `sql`'s text, so both
 * read the same facts the same way.
 */
export function tablesSql(sql: CatalogSql) {
  const byName = sql.RELATION.indexOf('\nWHERE c.relname = $2');
  if (byName < 0) throw new Error('The catalog query no longer contains: WHERE c.relname = $2');
  return {
    RELATIONS: `${sql.RELATION.slice(0, byName)}
WHERE c.relkind IN ('r', 'p', 'v', 'm') AND NOT c.relispartition AND ${schemaFilter()}
ORDER BY n.nspname, c.relname`,
    COLUMNS: forRelations(sql.COLUMNS, 'a.attrelid'),
    CONSTRAINTS: forRelations(sql.CONSTRAINTS, 'con.conrelid'),
    INDEXES: forRelations(sql.INDEXES, 'i.indrelid'),
    TABLE_TRIGGERS: forRelations(sql.TABLE_TRIGGERS, 't.tgrelid'),
    REFERENCED_BY: forRelations(sql.REFERENCED_BY, 'con.confrelid'),
    SEQUENCES: forRelations(sql.SEQUENCES, 'd.refobjid'),
  };
}
