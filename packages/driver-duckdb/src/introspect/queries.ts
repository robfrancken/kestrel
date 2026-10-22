// The catalog queries of the DuckDB introspector (WP 5.4 plan §2.8): DuckDB's metadata functions, each scoped to
// one database and, from `$2` on, one schema and optionally one table. Parameters are bound, never inlined. Each
// function is the system catalog's, by its qualified name: a database file's own macros come before the built-ins, so
// a file could redefine system.main.duckdb_tables() (review of #253).

/** Schemas that hold DuckDB's own catalog views. */
export const SYSTEM_SCHEMAS = "('information_schema', 'pg_catalog')";

export const SCHEMAS = `SELECT schema_name AS name FROM system.main.duckdb_schemas()
WHERE database_name = $1 AND schema_name NOT IN ${SYSTEM_SCHEMAS} ORDER BY schema_name`;

/** `$1` database, `$2` schema (null: every user schema). */
const inScope = `database_name = $1 AND ($2::VARCHAR IS NULL OR schema_name = $2) AND schema_name NOT IN ${SYSTEM_SCHEMAS}`;
/** …and `$3` one name (null: all). */
const named = (column: string) => `${inScope} AND ($3::VARCHAR IS NULL OR ${column} = $3)`;

export const TABLES = `SELECT schema_name AS schema, table_name AS name, comment, estimated_size AS rows, sql
FROM system.main.duckdb_tables() WHERE ${named('table_name')} AND NOT internal ORDER BY schema_name, table_name`;

export const VIEWS = `SELECT schema_name AS schema, view_name AS name, comment, sql
FROM system.main.duckdb_views() WHERE ${named('view_name')} AND NOT internal ORDER BY schema_name, view_name`;

export const INDEXES = `SELECT schema_name AS schema, index_name AS name, table_name AS "table", is_unique AS unique,
  expressions, sql
FROM system.main.duckdb_indexes() WHERE ${named('table_name')} ORDER BY schema_name, index_name`;

export const INDEX_BY_NAME = `SELECT sql FROM system.main.duckdb_indexes() WHERE ${named('index_name')}`;

export const SEQUENCES = `SELECT schema_name AS schema, sequence_name AS name, comment, sql
FROM system.main.duckdb_sequences() WHERE ${named('sequence_name')} AND NOT temporary ORDER BY schema_name, sequence_name`;

export const ENUMS = `SELECT schema_name AS schema, type_name AS name, comment
FROM system.main.duckdb_types() WHERE ${named('type_name')} AND logical_type = 'ENUM' AND NOT internal
ORDER BY schema_name, type_name`;

export const COLUMNS = `SELECT schema_name AS schema, table_name AS "table", column_name AS name, column_index AS ordinal,
  data_type AS "dataType", is_nullable AS nullable, column_default AS "default", comment,
  numeric_precision AS precision, numeric_scale AS scale, character_maximum_length AS length
FROM system.main.duckdb_columns() WHERE ${named('table_name')} AND NOT internal ORDER BY schema_name, table_name, column_index`;

/** Every constraint of the scope's tables, and every foreign key of the database (for `referencedBy`). */
export const CONSTRAINTS = `SELECT schema_name AS schema, table_name AS "table", constraint_index AS position,
  constraint_type AS type, constraint_name AS name, constraint_text AS text,
  constraint_column_names AS columns, referenced_table AS "referencedTable",
  referenced_column_names AS "referencedColumns"
FROM system.main.duckdb_constraints()
WHERE (${named('table_name')}) OR (database_name = $1 AND constraint_type = 'FOREIGN KEY')
ORDER BY schema_name, table_name, constraint_index`;
