import type { ObjectKind, SchemaNode } from '@suite/contracts';
import type { IntrospectOptions } from '@suite/driver-api';

import { count, kindOfEngine, text, type Catalog } from './run';

// The objects of one database (plan §2.14): tables, views and materialized views from system.tables, temporary tables
// left out, and SQL user-defined functions, which belong to the server and are listed under every database.

export const OBJECTS_SQL =
  'SELECT name, engine, comment, total_rows, total_bytes FROM system.tables ' +
  'WHERE database = {db:String} AND NOT is_temporary ORDER BY name';
const FUNCTIONS_SQL = "SELECT name FROM system.functions WHERE origin = 'SQLUserDefined' ORDER BY name";

export async function objectsOf(
  catalog: Catalog,
  database: string,
  kinds: ObjectKind[] | undefined,
  opts?: IntrospectOptions,
): Promise<SchemaNode[]> {
  const wanted = (kind: ObjectKind) => kinds === undefined || kinds.includes(kind);
  const nodes: SchemaNode[] = [];
  if (wanted('table') || wanted('view') || wanted('materializedView'))
    for (const row of await catalog(OBJECTS_SQL, { db: database }, opts)) {
      const kind = kindOfEngine(text(row.engine));
      if (!wanted(kind)) continue;
      const rows = count(row.total_rows);
      const bytes = count(row.total_bytes);
      nodes.push({
        ref: { connectionId: '', database, schema: null, name: text(row.name), kind },
        ...(text(row.comment) === '' ? {} : { comment: text(row.comment) }),
        ...(rows === null ? {} : { rowEstimate: rows }),
        ...(bytes === null ? {} : { sizeBytes: bytes }),
      });
    }
  if (wanted('function'))
    for (const row of await catalog(FUNCTIONS_SQL, {}, opts))
      nodes.push({
        ref: { connectionId: '', database, schema: null, name: text(row.name), kind: 'function' },
      });
  return nodes;
}
