import type { ObjectKind, ObjectRef, SchemaNode } from '@suite/contracts';

import { HIDDEN_SCHEMAS, checkDatabase, isSystemSchema, ref, relationKind, type Catalog } from './catalog';

// Object lists for the explorer (WP 1.1 item 7): one set-based query per object family, never one per table.
// `rowEstimate` comes from `reltuples` (absent when never analyzed) and `sizeBytes` from `relpages`.

interface RelationRow {
  schema: string;
  name: string;
  relkind: string;
  isPartition: boolean;
  parent: string | null;
  comment: string | null;
  reltuples: number;
  sizeBytes: number | null;
}

interface RoutineRow {
  schema: string;
  name: string;
  prokind: string;
  signature: string;
  comment: string | null;
}

interface NamedRow {
  schema: string;
  name: string;
  parent: string | null;
  comment: string | null;
}

/** With no schema, every schema the explorer shows except the system ones. */
const schemaFilter = (column = 'n.nspname') =>
  `${HIDDEN_SCHEMAS} AND (($1::text IS NULL AND ${column} NOT IN ('pg_catalog', 'information_schema'))
     OR ${column} = $1)`;

/** `parent` is a partition's parent table or an index's table. */
const RELATIONS_SQL = `SELECT n.nspname AS schema, c.relname AS name, c.relkind::text AS relkind,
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
ORDER BY n.nspname, c.relname`;

const ROUTINES_SQL = `SELECT n.nspname AS schema, p.proname AS name, p.prokind::text AS prokind,
  pg_catalog.pg_get_function_identity_arguments(p.oid) AS signature, d.description AS comment
FROM pg_catalog.pg_proc p
JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
LEFT JOIN pg_catalog.pg_description d
  ON d.objoid = p.oid AND d.classoid = 'pg_catalog.pg_proc'::regclass AND d.objsubid = 0
WHERE p.prokind = ANY($2::"char"[]) AND ${schemaFilter()}
ORDER BY n.nspname, p.proname, signature`;

/** Triggers name their table in `parent`. */
const TRIGGERS_SQL = `SELECT n.nspname AS schema, t.tgname AS name, c.relname AS parent, d.description AS comment
FROM pg_catalog.pg_trigger t
JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_catalog.pg_description d
  ON d.objoid = t.oid AND d.classoid = 'pg_catalog.pg_trigger'::regclass AND d.objsubid = 0
WHERE NOT t.tgisinternal AND ${schemaFilter()}
ORDER BY n.nspname, t.tgname, c.relname`;

/** Enums, domains and stand-alone composite types (not the row types every table has). */
const TYPES_SQL = `SELECT n.nspname AS schema, t.typname AS name, NULL::text AS parent, d.description AS comment
FROM pg_catalog.pg_type t
JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
LEFT JOIN pg_catalog.pg_class c ON c.oid = t.typrelid
LEFT JOIN pg_catalog.pg_description d
  ON d.objoid = t.oid AND d.classoid = 'pg_catalog.pg_type'::regclass AND d.objsubid = 0
WHERE (t.typtype IN ('e', 'd') OR (t.typtype = 'c' AND c.relkind = 'c')) AND ${schemaFilter()}
ORDER BY n.nspname, t.typname`;

const RELKINDS: Partial<Record<ObjectKind, string[]>> = {
  table: ['r', 'p'],
  partition: ['r', 'p', 'f'],
  view: ['v'],
  materializedView: ['m'],
  foreignTable: ['f'],
  sequence: ['S'],
  index: ['i', 'I'],
};

const ALL_KINDS: ObjectKind[] = [
  'table',
  'partition',
  'view',
  'materializedView',
  'foreignTable',
  'sequence',
  'index',
  'function',
  'procedure',
  'trigger',
  'type',
];

function node(
  r: ObjectRef,
  extras: { comment: string | null; parent?: string | null; rowEstimate?: number; sizeBytes?: number },
): SchemaNode {
  const out: SchemaNode = { ref: r };
  if (extras.comment !== null) out.comment = extras.comment;
  if (extras.rowEstimate !== undefined) out.rowEstimate = extras.rowEstimate;
  if (extras.sizeBytes !== undefined) out.sizeBytes = extras.sizeBytes;
  if (extras.parent !== undefined && extras.parent !== null) out.parentName = extras.parent;
  if (r.schema !== null && isSystemSchema(r.schema)) out.isSystem = true;
  return out;
}

export async function listObjects(
  catalog: Catalog,
  scope: { database: string | null; schema: string | null },
  kinds: ObjectKind[] = ALL_KINDS,
): Promise<SchemaNode[]> {
  checkDatabase(catalog, scope.database);
  const wanted = new Set(kinds);
  const db = catalog.database;
  const relkinds = [...new Set(kinds.flatMap((kind) => RELKINDS[kind] ?? []))];
  const prokinds = [...(wanted.has('function') ? ['f'] : []), ...(wanted.has('procedure') ? ['p'] : [])];

  const [relations, routines, triggers, types] = await Promise.all([
    relkinds.length === 0 ? [] : catalog.rows<RelationRow>(RELATIONS_SQL, [scope.schema, relkinds]),
    prokinds.length === 0 ? [] : catalog.rows<RoutineRow>(ROUTINES_SQL, [scope.schema, prokinds]),
    wanted.has('trigger') ? catalog.rows<NamedRow>(TRIGGERS_SQL, [scope.schema]) : [],
    wanted.has('type') ? catalog.rows<NamedRow>(TYPES_SQL, [scope.schema]) : [],
  ]);

  const nodes: SchemaNode[] = [];
  for (const row of relations) {
    const kind = relationKind(row.relkind, row.isPartition);
    if (kind === null || !wanted.has(kind)) continue;
    const hasRows = row.relkind === 'r' || row.relkind === 'p' || row.relkind === 'm';
    nodes.push(
      node(ref(db, row.schema, row.name, kind), {
        comment: row.comment,
        parent: kind === 'partition' || kind === 'index' ? row.parent : null,
        ...(hasRows && row.reltuples >= 0 ? { rowEstimate: row.reltuples } : {}),
        ...(row.sizeBytes !== null ? { sizeBytes: row.sizeBytes } : {}),
      }),
    );
  }
  for (const row of routines) {
    const kind = row.prokind === 'p' ? 'procedure' : 'function';
    nodes.push(node(ref(db, row.schema, row.name, kind, row.signature), { comment: row.comment }));
  }
  for (const row of triggers)
    // A trigger is named per table: its ref carries the table in `signature`, which DROP and RENAME need.
    nodes.push(
      node(ref(db, row.schema, row.name, 'trigger', row.parent ?? undefined), {
        comment: row.comment,
        parent: row.parent,
      }),
    );
  for (const row of types) nodes.push(node(ref(db, row.schema, row.name, 'type'), { comment: row.comment }));
  return nodes;
}
