import type { ObjectKind, ObjectRef, SchemaNode } from '@suite/contracts';

import { checkDatabase, isSystemSchema, ref, relationKind, type Catalog } from './catalog';
import type { CatalogSql } from './sql';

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
  sql: CatalogSql,
  scope: { database: string | null; schema: string | null },
  kinds: ObjectKind[] = ALL_KINDS,
): Promise<SchemaNode[]> {
  checkDatabase(catalog, scope.database);
  const wanted = new Set(kinds);
  const db = catalog.database;
  const relkinds = [...new Set(kinds.flatMap((kind) => RELKINDS[kind] ?? []))];
  const prokinds = [...(wanted.has('function') ? ['f'] : []), ...(wanted.has('procedure') ? ['p'] : [])];

  const [relations, routines, triggers, types] = await Promise.all([
    relkinds.length === 0 ? [] : catalog.rows<RelationRow>(sql.RELATIONS, [scope.schema, relkinds]),
    prokinds.length === 0 ? [] : catalog.rows<RoutineRow>(sql.ROUTINES, [scope.schema, prokinds]),
    wanted.has('trigger') ? catalog.rows<NamedRow>(sql.TRIGGERS, [scope.schema]) : [],
    wanted.has('type') ? catalog.rows<NamedRow>(sql.TYPES, [scope.schema]) : [],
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
