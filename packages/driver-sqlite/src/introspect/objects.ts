import type { ObjectKind, ObjectRef, SchemaNode } from '@suite/contracts';

import { text, type Run } from './run';

// The explorer's objects from sqlite_schema (WP 1.3 item 7): tables, views, triggers and indexes, without SQLite's
// own objects or libSQL's (LISTED).

const KINDS: Record<string, ObjectKind> = {
  table: 'table',
  view: 'view',
  trigger: 'trigger',
  index: 'index',
};

/**
 * The sqlite_schema rows `m` the explorer and autocomplete show: not SQLite's own `sqlite_%` objects (statistics
 * tables, automatic indexes), nor libSQL's (WP 5.7): its `libsql_%` tables, and the `<index>_shadow` table and
 * `<index>_shadow_idx` index of each vector index. The vector index itself is listed.
 */
export const LISTED = `m.name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND m.name NOT LIKE 'libsql\\_%' ESCAPE '\\'
AND m.name NOT IN (SELECT v.name || s.suffix FROM sqlite_schema v, (SELECT '_shadow' AS suffix UNION ALL
  SELECT '_shadow_idx') s WHERE v.type = 'index' AND instr(lower(v.sql), 'libsql_vector_idx(') > 0)`;

export const OBJECTS_SQL = `SELECT m.type, m.name FROM sqlite_schema m
WHERE m.type IN ('table', 'view', 'trigger', 'index') AND ${LISTED}
ORDER BY m.name, m.type`;

export const objectRef = (name: string, kind: ObjectKind): ObjectRef => ({
  connectionId: '',
  database: null,
  schema: null,
  name,
  kind,
});

export async function listObjects(run: Run, kinds?: ObjectKind[]): Promise<SchemaNode[]> {
  const nodes: SchemaNode[] = [];
  for (const row of await run(OBJECTS_SQL)) {
    const kind = KINDS[text(row['type'])];
    if (!kind || (kinds && !kinds.includes(kind))) continue;
    nodes.push({ ref: objectRef(text(row['name']), kind) });
  }
  return nodes;
}

/** The stored SQL and type of one object, or null when it doesn't exist. */
export async function storedObject(
  run: Run,
  name: string,
): Promise<{ type: string; sql: string; table: string } | null> {
  const [row] = await run('SELECT type, sql, tbl_name FROM sqlite_schema WHERE name = ?', [name]);
  return row ? { type: text(row['type']), sql: text(row['sql']), table: text(row['tbl_name']) } : null;
}
