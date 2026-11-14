import type { CompletionSchema, ObjectKind } from '@suite/contracts';

import { checkDatabase, relationKind, type Catalog } from './catalog';
import type { CatalogSql } from './sql';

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

const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8');

export async function loadCompletion(
  catalog: Catalog,
  sql: CatalogSql,
  scope: { database: string | null; schema: string | null },
  capBytes = COMPLETION_CAP_BYTES,
): Promise<CompletionSchema> {
  checkDatabase(catalog, scope.database);
  const [facts] = await catalog.rows<ScopeRow>(sql.SCOPE);
  const defaultSchema = scope.schema ?? facts?.defaultSchema ?? null;
  // Columns go to the default schema first, then the rest of the search path in order.
  const columnSchemas = [
    ...new Set([...(defaultSchema === null ? [] : [defaultSchema]), ...(facts?.searchPath ?? [])]),
  ];
  const [tables, columns, functions] = await Promise.all([
    catalog.rows<TableRow>(sql.COMPLETION_TABLES, [columnSchemas]),
    catalog.rows<ColumnsRow>(sql.COMPLETION_COLUMNS, [columnSchemas]),
    catalog.rows<FunctionRow>(sql.COMPLETION_FUNCTIONS, [columnSchemas]),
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
