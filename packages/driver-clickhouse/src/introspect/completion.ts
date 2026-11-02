import type { CompletionSchema, ObjectKind } from '@suite/contracts';
import type { IntrospectOptions } from '@suite/driver-api';

import { kindOfEngine, text, type Catalog } from './run';

// The editor's completion data for one database (plan §2.14): one query over system.columns, with each table's engine
// for its kind. Capped like every driver's payload: past MAX_COLUMNS the rest is left out and `truncated` says so.

const MAX_COLUMNS = 100_000;
/** One row past the cap, so `truncated` is known without reading the rest. */
const SQL =
  'SELECT c.table AS table, c.name AS name, c.type AS type, t.engine AS engine FROM system.columns AS c ' +
  'INNER JOIN system.tables AS t ON t.database = c.database AND t.name = c.table ' +
  `WHERE c.database = {db:String} ORDER BY c.table, c.position LIMIT ${MAX_COLUMNS + 1}`;

export async function completionOf(
  catalog: Catalog,
  database: string,
  opts?: IntrospectOptions,
): Promise<CompletionSchema> {
  const rows = await catalog(SQL, { db: database }, opts);
  const tables = new Map<string, { kind: ObjectKind; columns: { name: string; dataType: string }[] }>();
  for (const row of rows.slice(0, MAX_COLUMNS)) {
    const name = text(row.table);
    let table = tables.get(name);
    if (table === undefined) {
      table = { kind: kindOfEngine(text(row.engine)), columns: [] };
      tables.set(name, table);
    }
    table.columns.push({ name: text(row.name), dataType: text(row.type) });
  }
  return {
    defaultSchema: null,
    schemas: [],
    tables: [...tables].map(([name, table]) => ({
      schema: null,
      name,
      kind: table.kind,
      columns: table.columns,
    })),
    functions: [],
    truncated: rows.length > MAX_COLUMNS,
  };
}
