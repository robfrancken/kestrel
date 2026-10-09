import type { CompletionSchema, ObjectKind } from '@suite/contracts';

import { HIDDEN_SCHEMAS, checkDatabase, relationKind, type Catalog } from './catalog';

// Completion data for the SQL editor (WP 1.1 item 7): every table and view, with columns for the `search_path`
// schemas (the default schema first), names only elsewhere, and function names. The payload is capped at 5 MB.

export const COMPLETION_CAP_BYTES = 5 * 1024 * 1024;

interface ScopeRow {
  defaultSchema: string | null;
  searchPath: string[];
  schemas: string[];
}

interface TableRow {
  schema: string;
  name: string;
  relkind: string;
  isPartition: boolean;
}

interface ColumnsRow {
  schema: string;
  name: string;
  columns: { name: string; dataType: string }[];
}

interface FunctionRow {
  schema: string;
  name: string;
  signature: string;
}

const SCOPE_SQL = `SELECT current_schema() AS "defaultSchema", current_schemas(false) AS "searchPath",
  ARRAY(SELECT n.nspname FROM pg_catalog.pg_namespace n WHERE ${HIDDEN_SCHEMAS} ORDER BY n.nspname) AS schemas`;

/** User schemas, plus any system schema the search path names explicitly. */
const VISIBLE = `${HIDDEN_SCHEMAS} AND (n.nspname NOT IN ('pg_catalog', 'information_schema') OR n.nspname = ANY($1))`;

const TABLES_SQL = `SELECT n.nspname AS schema, c.relname AS name, c.relkind::text AS relkind,
  c.relispartition AS "isPartition"
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND ${VISIBLE}
ORDER BY n.nspname, c.relname`;

const COLUMNS_SQL = `SELECT n.nspname AS schema, c.relname AS name,
  json_agg(json_build_object('name', a.attname, 'dataType', pg_catalog.format_type(a.atttypid, a.atttypmod))
           ORDER BY a.attnum) AS columns
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname = ANY($1)
GROUP BY n.nspname, c.relname`;

const FUNCTIONS_SQL = `SELECT n.nspname AS schema, p.proname AS name,
  pg_catalog.pg_get_function_identity_arguments(p.oid) AS signature
FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
WHERE p.prokind IN ('f', 'p') AND ${VISIBLE}
ORDER BY n.nspname, p.proname, signature`;

const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8');

export async function loadCompletion(
  catalog: Catalog,
  scope: { database: string | null; schema: string | null },
  capBytes = COMPLETION_CAP_BYTES,
): Promise<CompletionSchema> {
  checkDatabase(catalog, scope.database);
  const [facts] = await catalog.rows<ScopeRow>(SCOPE_SQL);
  const defaultSchema = scope.schema ?? facts?.defaultSchema ?? null;
  // Columns go to the default schema first, then the rest of the search path in order.
  const columnSchemas = [
    ...new Set([...(defaultSchema === null ? [] : [defaultSchema]), ...(facts?.searchPath ?? [])]),
  ];
  const [tables, columns, functions] = await Promise.all([
    catalog.rows<TableRow>(TABLES_SQL, [columnSchemas]),
    catalog.rows<ColumnsRow>(COLUMNS_SQL, [columnSchemas]),
    catalog.rows<FunctionRow>(FUNCTIONS_SQL, [columnSchemas]),
  ]);

  const result: CompletionSchema = {
    defaultSchema,
    schemas: facts?.schemas ?? [],
    tables: [],
    functions: [],
    truncated: false,
  };
  let size = bytes(result);
  const fits = (value: unknown): boolean => {
    const extra = bytes(value) + 1;
    if (size + extra > capBytes) {
      result.truncated = true;
      return false;
    }
    size += extra;
    return true;
  };

  // Names first, so every table is there before any column list takes space.
  const entries: CompletionSchema['tables'] = [];
  for (const row of tables) {
    const kind: ObjectKind = relationKind(row.relkind, row.isPartition) ?? 'table';
    const entry = { schema: row.schema, name: row.name, kind, columns: null };
    if (!fits(entry)) break;
    entries.push(entry);
  }
  for (const row of functions) {
    const entry = { schema: row.schema, name: row.name, signature: row.signature };
    if (!fits(entry)) break;
    result.functions.push(entry);
  }
  const byName = new Map(entries.map((entry) => [`${entry.schema}\u0000${entry.name}`, entry]));
  const rank = new Map(columnSchemas.map((schema, i) => [schema, i]));
  const ordered = [...columns].sort(
    (a, b) =>
      (rank.get(a.schema) ?? 0) - (rank.get(b.schema) ?? 0) ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );
  for (const row of ordered) {
    const entry = byName.get(`${row.schema}\u0000${row.name}`);
    if (!entry) continue;
    // `null` → the list: the JSON grows by the list's size minus the 4 bytes of `null`.
    const extra = bytes(row.columns) - 4;
    if (size + extra > capBytes) {
      result.truncated = true;
      continue;
    }
    size += extra;
    entry.columns = row.columns;
  }
  result.tables = entries;
  return result;
}
